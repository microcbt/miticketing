import './docs.css';

const toc = [
  { id: 'overview', label: 'Overview' },
  { id: 'features', label: 'Features' },
  { id: 'roles', label: 'Who it serves' },
  { id: 'journeys', label: 'User journeys' },
  { id: 'api', label: 'API reference' },
  { id: 'testing', label: 'Testing the API' },
  { id: 'security', label: 'Authentication & security' },
  { id: 'database', label: 'Database' },
  { id: 'local', label: 'Running locally' },
  { id: 'deployment', label: 'Deployment' },
  { id: 'support', label: 'Support & FAQ' },
];

const roles = [
  ['Public visitor', 'Browse published events, nearby events, public communities and organiser profiles. Register and verify an email address.'],
  ['Participant', 'Reserve free or paid tickets, track booking history, keep QR tickets in the wallet, transfer or cancel tickets, check in, and complete tasks and opportunities.'],
  ['Event staff', 'Delegated check-in, QR ticket validation, entitlement redemption and booking management for a single event.'],
  ['Organiser', 'Create and publish events, configure venues and ticket tiers, review attendee bookings and revenue summaries, and manage event staff.'],
  ['Community admin', 'Manage members and membership applications, publish tasks and opportunities, run contribution cycles, and configure recognition, notifications and analytics.'],
  ['Platform Operations Admin', 'Read and act on governance queues such as community applications, membership changes and moderation. Granted by a Super Admin, without platform configuration access.'],
  ['Super Admin', 'Full governance, platform configuration, event categories, point ceilings, staff role management and audit history.'],
];

const apiSystem = [
  ['GET', '/health', 'Public', 'Database connectivity and API health check. Returns 200 when the database is reachable, 503 otherwise.'],
  ['GET', '/health/validate?value=7', 'Public', 'Query validation envelope check. The value must be at least 1.'],
];

const apiAuth = [
  ['POST', '/api/v1/auth/register', 'Public', 'Create an account with email, password, username and display name.'],
  ['POST', '/api/v1/auth/login', 'Public', 'Sign in and receive an access token and refresh token.'],
  ['POST', '/api/v1/auth/verify-email', 'Public', 'Verify an email address with the one-time token sent by email.'],
  ['POST', '/api/v1/auth/verification/resend', 'Public', 'Resend the verification email.'],
  ['POST', '/api/v1/auth/refresh', 'Public', 'Rotate the refresh token and issue a new access/refresh pair.'],
  ['POST', '/api/v1/auth/logout', 'Public', 'Revoke the refresh session and invalidate the access token.'],
  ['POST', '/api/v1/auth/password-reset/request', 'Public', 'Request a password reset email. Rate-limited and always returns a generic response.'],
  ['POST', '/api/v1/auth/password-reset/confirm', 'Public', 'Confirm a password reset with the token and a new password.'],
  ['GET', '/api/v1/auth/me', 'Bearer', 'Current authenticated user, profile and community memberships.'],
  ['GET', '/api/v1/auth/google/config', 'Public', 'Whether Google sign-in is configured.'],
  ['GET', '/api/v1/auth/google/start', 'Public', 'Start the Google OIDC PKCE flow.'],
  ['GET', '/api/v1/auth/google/callback', 'Public', 'Google OIDC provider callback.'],
  ['POST', '/api/v1/auth/google/complete', 'Public', 'Exchange the grant and verifier for MiTicketing session tokens.'],
  ['GET / PATCH', '/api/v1/profiles/me', 'Bearer', 'View or update the caller profile, including bio, location, interests, skills and visibility.'],
  ['GET', '/api/v1/profiles/:userId', 'Optional', 'View a visibility-filtered public profile.'],
  ['GET / PUT', '/api/v1/profiles/organiser/me', 'Bearer', 'View or create and update the caller organiser profile.'],
  ['GET', '/api/v1/profiles/organizers/:userId', 'Optional', 'Public organiser profile with upcoming and past published events.'],
];

const apiEvents = [
  ['GET', '/api/v1/events/locations/nigeria', 'Public', 'Nigerian states and local government areas reference list.'],
  ['GET', '/api/v1/events/categories', 'Public', 'Event categories, with an active-only filter.'],
  ['GET', '/api/v1/events', 'Optional', 'Discover events with search, category, location type, status, community and pagination filters.'],
  ['GET', '/api/v1/events/nearby', 'Optional', 'Nearby events using haversine distance from a latitude and longitude.'],
  ['POST', '/api/v1/events', 'Organiser / Admin', 'Create a draft event in an active community.'],
  ['GET', '/api/v1/events/:eventId', 'Optional', 'Event detail.'],
  ['PATCH', '/api/v1/events/:eventId', 'Owner / Manager / Admin', 'Update event details and venue.'],
  ['DELETE', '/api/v1/events/:eventId', 'Owner / Admin', 'Soft-delete an event.'],
  ['POST / DELETE', '/api/v1/events/:eventId/publish', 'Owner / Admin', 'Publish or unpublish an event.'],
  ['POST / DELETE', '/api/v1/events/:eventId/cover-image', 'Owner / Admin', 'Upload or remove a cover image.'],
  ['GET', '/api/v1/events/:eventId/analytics', 'Owner / Manager / Admin', 'Ticket, attendance, contribution, badge and Impact summary for the event.'],
  ['GET / PUT / DELETE', '/api/v1/events/:eventId/bookmark', 'Bearer', 'Check, save or remove an event bookmark.'],
  ['GET / POST / DELETE', '/api/v1/events/:eventId/staff', 'Owner / Admin', 'List, assign or revoke delegated event staff.'],
];

const apiTickets = [
  ['GET', '/api/v1/events/:eventId/ticket-types', 'Optional', 'List public ticket tiers, or all tiers for maintainers.'],
  ['POST', '/api/v1/events/:eventId/ticket-types', 'Owner / Admin', 'Create a ticket tier with name, price, currency, quantity and purchase limits.'],
  ['PATCH', '/api/v1/events/:eventId/ticket-types/:ticketTypeId', 'Owner / Admin', 'Update a tier. Price and currency cannot change after tickets are issued.'],
  ['DELETE', '/api/v1/events/:eventId/ticket-types/:ticketTypeId', 'Owner / Admin', 'Delete an unused tier. Returns 409 if any tickets exist.'],
  ['POST', '/api/v1/events/:eventId/orders', 'Bearer', 'Reserve a ticket order with an idempotency key and inventory row locking.'],
  ['GET', '/api/v1/orders/me', 'Bearer', 'Paginated booking history, also available as /api/v1/reservations/me.'],
  ['GET', '/api/v1/orders/:orderId', 'Bearer (owner)', 'Order detail with event, venue, payment and tickets.'],
  ['GET', '/api/v1/events/:eventId/bookings', 'Owner / Manager / Admin', 'Searchable event bookings with count, sum, average, minimum and maximum aggregates.'],
  ['PATCH', '/api/v1/events/:eventId/bookings/:orderId', 'Owner / Manager / Admin', 'Update a booking status between confirmed and cancelled.'],
  ['GET', '/api/v1/tickets/me', 'Bearer', 'The caller ticket wallet.'],
  ['GET', '/api/v1/tickets/:ticketId', 'Bearer (holder / maintainer)', 'Ticket detail with QR token and entitlements.'],
  ['POST', '/api/v1/tickets/:ticketId/cancel', 'Bearer (holder)', 'Cancel a free active ticket.'],
  ['POST / DELETE', '/api/v1/tickets/:ticketId/transfers', 'Bearer (holder)', 'Create or revoke a ticket transfer link.'],
  ['GET / POST', '/api/v1/tickets/transfers/:token', 'Public / Bearer', 'Resolve or claim a ticket transfer.'],
  ['POST', '/api/v1/events/:eventId/tickets/validate', 'Owner / Staff / Admin', 'Validate a QR code at the door.'],
  ['POST', '/api/v1/events/:eventId/tickets/:ticketId/check-in', 'Bearer (holder)', 'Ticket-linked GPS or self check-in, and check-out.'],
  ['GET / POST / PATCH', '/api/v1/events/:eventId/entitlements', 'Owner / Staff / Admin', 'Manage ticket entitlements and redemptions.'],
];

const apiPayments = [
  ['POST', '/api/v1/payments/initialize', 'Bearer (order owner)', 'Start a provider checkout for an order.'],
  ['POST', '/api/v1/payments/verify-reference', 'Bearer (order owner)', 'Verify a payment reference server-side and confirm the order and tickets.'],
  ['POST', '/api/v1/payments/verify', 'Bearer', 'Verify a payment by payment id.'],
  ['POST', '/api/v1/payments/cancel', 'Bearer', 'Cancel a pending payment or order.'],
  ['POST', '/api/v1/payments/webhooks/:providerName', 'Provider HMAC', 'Signed webhook for Paystack, Flutterwave or Stripe events.'],
  ['GET', '/api/v1/payments/:paymentId', 'Bearer (owner / admin)', 'Retrieve a payment record.'],
  ['POST', '/api/v1/payments/:paymentId/refund', 'Owner / Admin', 'Refund a whole order.'],
  ['POST', '/api/v1/tickets/:ticketId/refund', 'Owner / Admin', 'Refund a single ticket.'],
  ['POST', '/api/v1/payments/:paymentId/reconcile', 'Owner / Admin', 'Reconcile against the authoritative provider status.'],
  ['GET', '/api/v1/payments/refunds/me', 'Bearer', 'The caller refund history.'],
];

const apiGovernance = [
  ['Communities & membership', '/api/v1/communities/*', 'Discover communities, view your memberships, create a community, submit and review applications, search and invite members, change roles and status, join or leave, and read the organiser dashboard and analytics.'],
  ['Platform staff & governance', '/api/v1/admin/platform/*', 'A Super Admin grants or revokes the ops_admin role with a mandatory audit reason. Super Admin and ops_admin review community applications, membership changes and moderation history. Platform configuration remains Super Admin only.'],
  ['Attendance', '/api/v1/events/:eventId/attendance/*', 'Check-in, peer confirmations, peer candidates, QR verification, review, roster and organiser review, plus per-event attendance configuration.'],
  ['Tasks & opportunities', '/api/v1/communities/:communityId/tasks, /api/v1/task-assignments/*, /api/v1/tasks/:taskId/*, /api/v1/activity-opportunities/*', 'Create tasks, accept and start assignments, submit evidence and attachments, verify attempts, and manage community opportunities.'],
  ['Engagement & recognition', '/api/v1/communities/:communityId/engagement/*, /api/v1/admin/communities/:communityId/*', 'Run contribution cycles, review activities, and configure badges, milestones, ranks, achievement rules, point rules, adjustments, leaderboards and notification rules.'],
  ['Notifications, promotions & search', '/api/v1/notifications/*, /api/v1/promotions/*, /api/v1/leaderboards/:communityId, /api/v1/search', 'In-app notifications and preferences, sponsored placements, community leaderboards, global search and personal archives.'],
];

function ApiTable({ rows }) {
  return (
    <div className="docs-table-wrap">
      <table className="docs-table">
        <thead>
          <tr>
            <th>Method</th>
            <th>Path</th>
            <th>Access</th>
            <th>What it does</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              <td><code className="docs-method">{row[0]}</code></td>
              <td><code>{row[1]}</code></td>
              <td>{row[2]}</td>
              <td>{row[3]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Code({ children }) {
  return (
    <pre className="docs-code"><code>{children}</code></pre>
  );
}

function Section({ id, title, children }) {
  return (
    <section id={id} className="docs-section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

export function Docs() {
  return (
    <div className="docs-layout">
      <aside className="docs-toc" aria-label="Documentation sections">
        <h2>On this page</h2>
        <nav>
          {toc.map(item => (
            <a key={item.id} href={`#${item.id}`}>{item.label}</a>
          ))}
        </nav>
      </aside>

      <article className="docs-content">
        <header className="docs-hero">
          <p className="docs-kicker">MiTicketing</p>
          <h1>Documentation</h1>
          <p>
            How the platform fits together, how to run it, and how to test the API.
            This page covers the product, the database, the REST API and the
            day-to-day operations of events, tickets, attendance and community
            recognition.
          </p>
        </header>

        <Section id="overview" title="Overview">
          <p>
            MiTicketing (Micro Impacts Ticketing, short name MIT) is a multi-tenant
            platform for event management, structured participant registration, and
            verified community participation. Organisers publish events, configure
            free or paid ticket tiers, validate QR codes at the venue, record
            verified attendance on each participant&apos;s member profile, and recognise
            ongoing community contributions in one place.
          </p>
          <p>
            Ticketing therefore does more than facilitate event entry: it provides a
            structured way to register participants and capture verified event
            participation. For example, when someone registers for a free community
            workshop, MiTicketing issues a QR ticket, validates that QR code at the
            venue, records their attendance, and associates that participation with
            their member profile. When they subsequently complete an assignment,
            attend additional training, and volunteer at another event, those
            verified activities build their cumulative contribution history.
          </p>
          <p>
            Community organisers and event hosts usually juggle event discovery,
            ticket sales, attendee verification, refunds and volunteer engagement
            across spreadsheets, chat groups and form tools. That fragmentation
            oversells inventory, hides booking visibility, weakens organiser
            identity, and makes attendance tracking manual and hard to audit.
          </p>
          <h3>What the platform sets out to do</h3>
          <ul>
            <li>Manage the full event lifecycle: create, edit, publish, unpublish and soft-delete events with venues, categories and cover media.</li>
            <li>Reserve tickets safely with database row locking, and give attendees a searchable booking history.</li>
            <li>Give organisers a public profile and a booking console with live revenue and attendance summaries.</li>
            <li>Protect every surface with role-based access control, tenant isolation and audit records.</li>
            <li>Associate verified workshop and training attendance, completed assignments, and event volunteering with each member profile&apos;s contribution history, Impact Points, badges and leaderboards.</li>
          </ul>
        </Section>

        <Section id="features" title="Features">
          <h3>Events</h3>
          <ul>
            <li>Create, edit, publish, unpublish and soft-delete events.</li>
            <li>Categories, rich descriptions, banner and cover images.</li>
            <li>Venues with Nigerian state and LGA location data, plus map pin selection.</li>
            <li>Event staff delegation for check-in, validation and booking management.</li>
            <li>Bookmarks, nearby search and event analytics.</li>
          </ul>
          <h3>Tickets &amp; bookings</h3>
          <ul>
            <li>Multiple ticket tiers with prices, currency, quantity, visibility and per-user limits.</li>
            <li>Concurrency-safe reservations with database row locking.</li>
            <li>Booking history, order detail and organiser booking management with revenue summaries.</li>
            <li>QR ticket wallet, offline access, transfers and cancellations.</li>
            <li>Ticket entitlements and redemptions.</li>
          </ul>
          <h3>Attendance</h3>
          <ul>
            <li>QR admission validation by event staff.</li>
            <li>GPS geofenced self check-in and check-out, with QR and organiser fallbacks.</li>
            <li>Peer confirmations and an organiser review roster.</li>
          </ul>
          <h3>Payments</h3>
          <ul>
            <li>Paystack, Flutterwave and Stripe providers, plus a test provider for development.</li>
            <li>Server-side reference verification and signed webhooks.</li>
            <li>Durable, idempotent refunds and provider reconciliation.</li>
          </ul>
          <h3>Communities &amp; recognition</h3>
          <ul>
            <li>Communities, membership applications, roles and moderation.</li>
            <li>Tasks, opportunities and evidence submission.</li>
            <li>Contribution cycles, Impact Points, badges, milestones, ranks and leaderboards.</li>
            <li>Notifications, sponsored placements and global search.</li>
          </ul>
          <h3>Platform operations</h3>
          <ul>
            <li>Platform Operations Admin governance scope granted by a Super Admin.</li>
            <li>Audit history, point ceilings, event categories and notification rules.</li>
            <li>Responsive web app with a PWA manifest and service worker.</li>
          </ul>
        </Section>

        <Section id="roles" title="Who it serves">
          <div className="docs-table-wrap">
            <table className="docs-table">
              <thead>
                <tr><th>Role</th><th>What they can do</th></tr>
              </thead>
              <tbody>
                {roles.map(([role, description]) => (
                  <tr key={role}><td><strong>{role}</strong></td><td>{description}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>

        <Section id="journeys" title="User journeys">
          <h3>Discover and book an event</h3>
          <ol>
            <li>Open Discover and search by keyword, category, location type or distance.</li>
            <li>Open an event to read the description, venue, date and ticket tiers.</li>
            <li>Choose a tier and reserve it. Free tickets confirm immediately; paid tickets continue to checkout.</li>
            <li>Track the booking under My bookings and open the QR ticket from the wallet.</li>
          </ol>
          <h3>Run an event as an organiser</h3>
          <ol>
            <li>Set up the organiser profile with an organisation name, contact details and social links.</li>
            <li>Create an event, add the venue and cover image, then create ticket tiers.</li>
            <li>Publish the event so it appears in discovery and ticketing.</li>
            <li>Watch bookings arrive, search attendees and read the revenue summary.</li>
            <li>Validate QR codes at the door or assign event staff to do it.</li>
          </ol>
          <h3>Verify admission</h3>
          <ol>
            <li>Attendee opens the QR ticket in the wallet, including offline.</li>
            <li>Event staff scan the code, or the attendee self checks-in from inside the venue geofence.</li>
            <li>Peer confirmations and the organiser roster provide a second layer of verification.</li>
          </ol>
          <h3>Participate and earn recognition</h3>
          <ol>
            <li>Join a community and pick up tasks or opportunities.</li>
            <li>Accept a task, complete it and submit evidence.</li>
            <li>A community admin reviews and verifies the submission.</li>
            <li>Earn Impact Points, badges, milestones and ranks, and follow the community leaderboard.</li>
          </ol>
          <h3>Govern a community or the platform</h3>
          <ol>
            <li>Community admins manage members, applications, tasks, contributions and recognition rules.</li>
            <li>A Super Admin provisions Platform Operations Admins, who work the governance queues.</li>
            <li>Every sensitive action is written to the audit log.</li>
          </ol>
        </Section>

        <Section id="api" title="API reference">
          <p>
            The REST API is served under <code>/api/v1</code>. In production the base
            URL is <code>https://miticketing.microcbt.com/api/v1</code>; locally it
            is <code>http://127.0.0.1:8000/api/v1</code>.
          </p>
          <p>
            Authenticate with a bearer token:{' '}
            <code>Authorization: Bearer &lt;access_token&gt;</code>. Tokens are bound
            to a revocable session, so signing out or rotating a refresh token
            invalidates them.
          </p>
          <p>
            Errors use a structured envelope with a machine-readable code, a message
            and a details list. Validation failures return <code>422</code> with
            field-level detail.
          </p>

          <h3>System &amp; health</h3>
          <ApiTable rows={apiSystem} />

          <h3>Authentication &amp; profiles</h3>
          <ApiTable rows={apiAuth} />

          <h3>Events, media &amp; staff</h3>
          <ApiTable rows={apiEvents} />

          <h3>Ticket types, orders &amp; bookings</h3>
          <ApiTable rows={apiTickets} />

          <h3>Payments &amp; refunds</h3>
          <ApiTable rows={apiPayments} />

          <h3>Communities, attendance, tasks &amp; governance</h3>
          <ApiTable rows={apiGovernance} />
        </Section>

        <Section id="testing" title="Testing the API">
          <p>Start with the health check:</p>
          <Code>{`$ curl https://miticketing.microcbt.com/health`}</Code>
          <p>Expected response:</p>
          <Code>{`{"status":"ok","database":"ok"}`}</Code>

          <h3>Register, verify and sign in</h3>
          <Code>{`$ curl -s -X POST https://miticketing.microcbt.com/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"you@example.com","password":"YourPassword123","username":"you","display_name":"Your Name"}'`}</Code>
          <p>
            Check the inbox for the verification email and verify the address before
            signing in. Signing in with an unverified account returns <code>403</code>.
          </p>
          <Code>{`$ curl -s -X POST https://miticketing.microcbt.com/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"you@example.com","password":"YourPassword123"}'`}</Code>
          <p>
            The response contains <code>access_token</code> and <code>refresh_token</code>.
            Send the access token on authenticated requests:
          </p>
          <Code>{`$ curl -s https://miticketing.microcbt.com/api/v1/auth/me \
  -H "Authorization: Bearer <access_token>"`}</Code>

          <h3>Error envelope</h3>
          <Code>{`{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": [{ "path": "email", "message": "A valid email is required" }]
  }
}`}</Code>

          <h3>Automated checks</h3>
          <p>These commands run from the repository root:</p>
          <Code>{`npm --workspace backend test
npm --workspace frontend run lint
npm --workspace frontend run build
node --test frontend/scripts/test-*.mjs frontend/src/__tests__/*.test.js
npm --workspace frontend run test:e2e`}</Code>
          <p>
            An importable Postman collection is included in the repository for
            interactive exploration of the endpoints above.
          </p>
        </Section>

        <Section id="security" title="Authentication &amp; security">
          <ul>
            <li>Passwords are hashed with bcrypt (12 rounds by default, configurable between 12 and 16).</li>
            <li>HS256 JWT access tokens are bound to revocable auth sessions, so logout and refresh rotation revoke prior tokens.</li>
            <li>Google OIDC sign-in uses a PKCE flow.</li>
            <li>Email verification is required before an account can sign in.</li>
            <li>Password reset is rate-limited and always returns a generic response.</li>
            <li>Role-based access control spans platform, community and event staff scopes, with tenant isolation between communities.</li>
            <li>All SQL uses parameterised queries, and request bodies are validated with Zod.</li>
            <li>CORS is restricted to an explicit allowlist, and production rate limiting is distributed through Redis.</li>
            <li>Responses carry X-Request-ID, X-Content-Type-Options, X-Frame-Options, Referrer-Policy and Permissions-Policy headers.</li>
            <li>Governance and other sensitive actions are recorded in an append-only audit log.</li>
          </ul>
          <div className="docs-note">
            Use a strong <code>SECRET_KEY</code> of at least 32 characters outside
            development, and never commit <code>.env</code> to the repository.
          </div>
        </Section>

        <Section id="database" title="Database">
          <p>
            MiTicketing stores data in MySQL 8.4 using InnoDB and the <code>utf8mb4</code>
            character set. The schema defines 58 tables in <code>backend/sql/schema.mysql.sql</code>,
            and the backend accesses them through <code>mysql2/promise</code> with direct
            parameterised queries.
          </p>
          <p>
            Critical reservation, payment and refund transitions run inside transactions
            that lock rows in a fixed order — Payment, Order, Ticket, PaymentRefund — to
            prevent overselling and double refunds. Isolated test and end-to-end runs use
            a <code>node:sqlite</code> bridge with the same parameterised queries.
          </p>
          <div className="docs-table-wrap">
            <table className="docs-table">
              <thead>
                <tr><th>Domain</th><th>Tables</th></tr>
              </thead>
              <tbody>
                <tr><td>Auth, sessions &amp; profiles</td><td>users, profiles, organiser_profiles, auth_sessions, auth_tokens, external_identities, google_auth_flows, notification_preferences</td></tr>
                <tr><td>Communities &amp; governance</td><td>organizations, communities, memberships</td></tr>
                <tr><td>Events, venues &amp; staff</td><td>venues, events, event_staff, event_bookmarks</td></tr>
                <tr><td>Ticketing, orders &amp; entitlements</td><td>ticket_types, orders, tickets, ticket_transfers, entitlements, ticket_entitlements, entitlement_redemptions</td></tr>
                <tr><td>Payments &amp; refunds</td><td>payments, payment_refunds</td></tr>
                <tr><td>Attendance &amp; verification</td><td>attendances, attendance_verifications, peer_confirmations</td></tr>
                <tr><td>Tasks &amp; evidence</td><td>tasks, task_assignments, task_submissions, task_attachments</td></tr>
                <tr><td>Opportunities &amp; contributions</td><td>activity_opportunities, opportunity_registrations, activities, contribution_cycles, contributions</td></tr>
                <tr><td>Impact &amp; recognition</td><td>impact_transactions, badges, badge_awards, milestones, milestone_requirements, milestone_awards, ranks, rank_requirements, rank_progressions, achievement_rules, achievement_awards</td></tr>
                <tr><td>Configuration, notifications &amp; audit</td><td>event_categories, point_rules, point_ceilings, contribution_bands, notification_rules, notifications, audit_logs, leaderboards, scheduled_notifications, promotions, personal_archives</td></tr>
              </tbody>
            </table>
          </div>
        </Section>

        <Section id="local" title="Running locally">
          <p>Requirements: Node.js 24 or newer and MySQL 8.4.</p>
          <ol>
            <li>Install workspace dependencies: <code>npm install</code>.</li>
            <li>Copy <code>.env.example</code> to <code>.env</code> and configure the database, <code>SECRET_KEY</code>, <code>FRONTEND_URL</code> and <code>CORS_ORIGINS</code>.</li>
            <li>Apply the schema: <code>node backend/scripts/migrate.js</code>.</li>
            <li>Optional, development only: <code>node backend/scripts/seed-demo.js</code> creates demo accounts, a community, events, tickets and tasks.</li>
            <li>Start the API: <code>npm --workspace backend start</code>.</li>
            <li>Start the frontend: <code>npm --workspace frontend run dev</code>.</li>
          </ol>
          <p>
            Vite serves the frontend on <code>http://localhost:5173</code> and proxies
            <code>/api/*</code> to Express on <code>http://127.0.0.1:8000</code>.
          </p>
          <h3>Key environment variables</h3>
          <div className="docs-table-wrap">
            <table className="docs-table">
              <thead>
                <tr><th>Variable</th><th>Purpose</th></tr>
              </thead>
              <tbody>
                <tr><td><code>ENVIRONMENT</code></td><td>development, test, staging or production.</td></tr>
                <tr><td><code>PORT</code></td><td>API port, 8000 by default.</td></tr>
                <tr><td><code>SECRET_KEY</code></td><td>Signing secret for tokens. Must be strong outside development.</td></tr>
                <tr><td><code>DATABASE_URL</code> / <code>MYSQL_*</code></td><td>MySQL 8.4 connection.</td></tr>
                <tr><td><code>FRONTEND_URL</code>, <code>CANONICAL_URL</code>, <code>CORS_ORIGINS</code></td><td>Frontend origin and allowed cross-origin requests.</td></tr>
                <tr><td><code>SERVE_STATIC_FRONTEND</code></td><td>Serve the built frontend from Express.</td></tr>
                <tr><td><code>GOOGLE_AUTH_ENABLED</code>, <code>GOOGLE_CLIENT_ID</code>, <code>GOOGLE_CLIENT_SECRET</code>, <code>GOOGLE_REDIRECT_URI</code></td><td>Google OIDC sign-in.</td></tr>
                <tr><td><code>PAYMENT_PROVIDER</code>, <code>PAYSTACK_SECRET_KEY</code></td><td>Payment provider and credentials. Flutterwave and Stripe keys are also supported.</td></tr>
                <tr><td><code>EMAIL_PROVIDER</code></td><td>memory, smtp, brevo or resend, with the matching credentials.</td></tr>
                <tr><td><code>STORAGE_PROVIDER</code>, <code>STORAGE_BUCKET</code></td><td>local or S3-compatible object storage.</td></tr>
                <tr><td><code>REDIS_URL</code>, <code>DISTRIBUTED_RATE_LIMIT_ENABLED</code></td><td>Distributed rate limiting.</td></tr>
              </tbody>
            </table>
          </div>
        </Section>

        <Section id="deployment" title="Deployment">
          <p>
            The application is deployed on Render. The Docker image starts the API
            through <code>backend/scripts/start-web.js</code>, which applies the
            migration idempotently before listening. The frontend can be served from
            the same service with <code>SERVE_STATIC_FRONTEND=true</code>, or built
            separately and pointed at the API with <code>VITE_API_ORIGIN</code>.
          </p>
          <p>Staging and production enforce a safe configuration:</p>
          <ul>
            <li>A strong <code>SECRET_KEY</code> of at least 32 characters.</li>
            <li>MySQL 8.4; SQLite is refused outside development and test.</li>
            <li>S3-compatible object storage with a bucket configured.</li>
            <li>Distributed Redis rate limiting enabled.</li>
            <li>A real email delivery provider, never the memory provider.</li>
            <li>Live payment provider credentials; the test provider is refused.</li>
          </ul>
          <h3>Live endpoints</h3>
          <ul>
            <li>Web app: <code>https://miticketing.microcbt.com</code></li>
            <li>API: <code>https://miticketing.microcbt.com/api/v1</code></li>
            <li>Health: <code>https://miticketing.microcbt.com/health</code></li>
          </ul>
          <div className="docs-note">
            Free hosting instances can idle out. A scheduled ping to the health
            endpoint keeps the service warm; see the keep-alive workflow in the repository.
          </div>
        </Section>

        <Section id="support" title="Support &amp; FAQ">
          <h3>I forgot my password</h3>
          <p>
            Use the forgot password link on the sign-in screen. The API issues a one-time
            reset token by email, and the reset page confirms it with a new password.
            Requests are rate-limited.
          </p>
          <h3>How do I create the first Super Admin?</h3>
          <p>
            Register and verify the operator account through the normal flow, then run
            from a trusted deployment shell with <code>DATABASE_URL</code> set:
          </p>
          <Code>{`node backend/scripts/provision-first-super-admin.js --email operator@example.com --confirm`}</Code>
          <p>
            The command refuses to run if a Super Admin already exists, if the account
            is inactive or unverified, or if confirmation is omitted.
          </p>
          <h3>Should I run the demo seed in production?</h3>
          <p>
            No. The demo seed creates accounts and content for local exploration only
            and must never run against staging or production.
          </p>
          <h3>Where can I report a problem or request a feature?</h3>
          <p>
            Open an issue in the repository at{' '}
            <a href="https://github.com/microcbt/miticketing" target="_blank" rel="noopener noreferrer">github.com/microcbt/miticketing</a>.
          </p>
        </Section>
      </article>
    </div>
  );
}
