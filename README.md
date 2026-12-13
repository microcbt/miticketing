# MiTicketing Architecture and Operations

**MiTicketing — Micro Impacts Ticketing** (short name: MIT). *Every Ripple Counts.*

**Brand promise:** Every event, every member, every contribution and every impact matters. MiTicketing is a unified platform that records, measures and recognises every member's participation, effort and contribution, turning individual actions into measurable collective impact.

Every member's activity creates a measurable ripple:

- Attending an event earns participation records.
- Volunteering records hours contributed.
- Completing a training programme records achievements.
- Organising an event records leadership contributions.
- Mentoring someone records knowledge-sharing contributions.
- Participating in community projects records impact.

## Architecture

MiTicketing is a Node.js (`v24`) + Express.js backend under `backend/` (`routes/`, `controllers/`, `middleware/`, `services/`, `integrations/`, `sql/`) and a Vite/React JavaScript + `react-router-dom` frontend under `frontend/`, backed by **MySQL 8.4** via **`mysql2/promise` with direct parameterised `?` SQL queries** (58 InnoDB tables in `backend/sql/schema.mysql.sql`, plus a `node:sqlite` test bridge for isolated local test/E2E suites).

The backend is authoritative for authentication (`bcryptjs` + HS256 JWT bound to revocable `auth_sessions`, Google OIDC PKCE), authorization (platform/community/`event_staff` RBAC), tenant scope, ticket/order/payment state (`SELECT ... FOR UPDATE` lock order `Payment -> Order -> Ticket -> PaymentRefund`), attendance, tasks, contributions, Impact Points, recognition, notifications, promotions, organiser profiles (`organiser_profiles`), booking history, and audit records.

## Local Setup

1. Install workspace dependencies (requires Node.js 24+):

   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env` and configure your MySQL 8.4 connection (`DB_CLIENT=mysql` and `DATABASE_URL=mysql://...` or `MYSQL_*`), `SECRET_KEY`, `FRONTEND_URL`, and `CORS_ORIGINS`.

3. Apply the 58-table MySQL schema and seed business configuration:

   ```bash
   node backend/scripts/migrate.js
   ```

4. (Optional, development only) Seed demo accounts, community, event, tickets, and tasks:

   ```bash
   node backend/scripts/seed-demo.js
   ```

5. Start the API and frontend dev servers:

   ```bash
   npm --workspace backend start
   npm --workspace frontend run dev
   ```

   Vite serves on `http://localhost:5173` and proxies `/api/*` to Express on `http://127.0.0.1:8000`.

## Database, Seeds, and First Platform Administrator

- **MySQL 8.4** is the primary database for development, staging, and production (`backend/sql/schema.mysql.sql`, `backend/sql/seed.mysql.sql`).
- **`node:sqlite`** (`backend/sql/schema.sqlite.sql`) is used automatically in isolated test/E2E runs when `DB_CLIENT=sqlite` / `ENVIRONMENT=test`.
- The development/demo seed (`backend/scripts/seed-demo.js`) creates demo accounts (including a Super Administrator) and must **never** be run against staging or production.
- To provision the first real platform Super Administrator, first register and email-verify the operator account through the normal authentication flow, then run this one-time command from a trusted deployment shell with `DATABASE_URL` set:

  ```bash
  node backend/scripts/provision-first-super-admin.js --email operator@example.com --confirm
  ```

  The command refuses to run if a Super Administrator already exists, if the account is inactive or unverified, or if confirmation is omitted. It promotes only that existing account and writes an append-only `platform.super_admin_bootstrapped` audit entry.

- Default event categories (`backend/sql/seed.mysql.sql`) can be created on initial schema migration or managed after sign-in via Platform Admin -> Event Categories (`super_admin` only).

## API and Authentication

- The REST API is prefixed `/api/v1` (plus `/health` and `/health/validate`).
- Login returns bearer access/refresh tokens (`Authorization: Bearer <access-token>`), bound to `auth_sessions` (`sid`) so logout and refresh rotation revoke prior tokens.
- Full endpoint documentation is available in the app at `/docs`. An importable Postman collection and the supporting design notes are under `docs/platform/`:
  - `docs/platform/PROJECT_PROPOSAL.md`
  - `docs/platform/WIREFRAMES_AND_USER_JOURNEYS.md`
  - `docs/platform/DATABASE_DESIGN.md`
  - `docs/platform/API_DOCUMENTATION.md`
  - `docs/platform/MiTicketing_Postman_Collection.json`

## Payments

Paystack is the primary payment provider (alongside Flutterwave/Stripe/Test adapters). Configure `PAYSTACK_SECRET_KEY` (and optional `PAYSTACK_WEBHOOK_SECRET`), then configure Paystack webhook delivery to `/api/v1/payments/webhooks/paystack`. Verification is server-side and checks reference, amount, currency, and status. Refund initiation (`Payment -> Order -> Ticket -> PaymentRefund`) and reconciliation are transactional and idempotent.

## Notifications

In-app notifications and participant preferences are available through `/api/v1/notifications`. Community notification rules are administered through `/api/v1/admin/communities/{communityId}/notification-rules`. Scheduled external delivery (`EMAIL_PROVIDER=smtp`, `PUSH_PROVIDER=http`) is claimed and processed with backoff by the notification worker:

```bash
node backend/scripts/notification-worker.js
```

## Geolocation, Recognition, and PWA/Offline

- Attendance requests GPS coordinates only on explicit user action, with QR and organizer fallback paths.
- Recognition definitions (`badges`, `milestones`, `ranks`, `achievement_rules`) are database-backed and tenant-scoped; awards use stable idempotency keys.
- The frontend includes a PWA manifest and service worker (`frontend/public/sw.js`). The offline ticket wallet is encrypted in device-local storage and cleared on sign-out; authenticated/private API responses are excluded from shared service-worker caching.

## Deployment and Operations

- Set `ENVIRONMENT=staging` or `production`, `DEBUG=false`, a strong `SECRET_KEY` (32+ chars), MySQL 8.4 `DATABASE_URL`, restricted `CORS_ORIGINS`, `DISTRIBUTED_RATE_LIMIT_ENABLED=true` with `REDIS_URL`, `STORAGE_PROVIDER=s3`, and Paystack credentials.
- `Dockerfile` (`node:24-slim`) starts the API via `node backend/scripts/start-web.js` (which applies `migrate.js` idempotently before listening). `compose.yaml` provides `api`, `worker`, `db` (`mysql:8.4`), and `redis`.
- Set `SERVE_STATIC_FRONTEND=true` if serving `frontend/dist` directly from Express, or set `VITE_API_ORIGIN` when deploying `frontend/dist` to a separate static host.
- **Keep-alive:** the free Render instance idles out after 15 minutes. `.github/workflows/keepalive.yml` pings `GET https://miticketing.microcbt.com/health` every 5 minutes (free on public repos). For a more robust monitor, add the same URL to UptimeRobot or cron-job.org.

## Validation

- **Backend tests:** `npm --workspace backend test` (`node --test tests/*.test.js`)
- **MySQL schema & seed check:** `node backend/scripts/migrate.js`
- **Frontend lint & build:** `npm --workspace frontend run lint && npm --workspace frontend run build`
- **Frontend unit & contract scripts:** `node --test frontend/scripts/test-*.mjs frontend/src/__tests__/*.test.js`
- **Playwright browser E2E:** `npm --workspace frontend run test:e2e`

Additional architecture, verification, and external integration documents:
- `docs/TRACEABILITY_MATRIX.md`
- `docs/EXTERNAL_VERIFICATION_RUNBOOK.md`
- `docs/EXTERNAL_VERIFICATION_MANIFEST.md`
- `docs/EXTERNAL_INTEGRATION_SETUP.md`
