# MiTicketing — REST API Documentation

- **Base URL:** `http://127.0.0.1:8000` (API prefix: `/api/v1`)
- **Authentication:** Bearer JWT (`Authorization: Bearer <access_token>`) bound to revocable `auth_sessions` (`sid` claim). Platform roles: `participant`, `ops_admin` (Platform Operation Admin — governance read/act), and `super_admin` (full governance + platform configuration + staff role management).
- **Error Envelope:** Structured JSON `{ "error": { "code": "...", "message": "...", "details": [...] } }` including FastAPI-compatible `422` Zod validation envelopes.
- **Observability:** Every response includes `X-Request-ID`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, and `Permissions-Policy`.

---

## 1. System & Health

| Method | Path | Auth | Description | Status Codes |
| --- | --- | --- | --- | --- |
| `GET` | `/health` | Public | Database connectivity and API health check | `200`, `503` |
| `GET` | `/health/validate?value=7` | Public | Query validation envelope verification (`value >= 1`) | `200`, `422` |

---

## 2. Authentication, Google OIDC & Profiles (incl. Project 5 Organiser Profiles)

| Method | Path | Auth | Description | Status Codes |
| --- | --- | --- | --- | --- |
| `POST` | `/api/v1/auth/register` | Public | Register user (`email`, `password` 12–72 chars, `username`, `display_name`) | `201`, `409`, `422`, `503` |
| `POST` | `/api/v1/auth/login` | Public | Sign in and obtain `access_token` + `refresh_token` | `200`, `401`, `403`, `429` |
| `POST` | `/api/v1/auth/verify-email` | Public | Verify email using one-time token | `200`, `400`, `422` |
| `POST` | `/api/v1/auth/verification/resend` | Public | Resend verification email | `200`, `422`, `503` |
| `POST` | `/api/v1/auth/refresh` | Public | Rotate refresh token and issue new access/refresh pair | `200`, `401`, `422` |
| `POST` | `/api/v1/auth/logout` | Public | Revoke refresh session and invalidate access token `sid` | `204`, `422` |
| `POST` | `/api/v1/auth/password-reset/request` | Public | Request password reset email (rate-limited, generic response) | `200`, `422`, `429` |
| `POST` | `/api/v1/auth/password-reset/confirm` | Public | Confirm password reset with `token` and `new_password` | `200`, `400`, `422`, `429` |
| `GET` | `/api/v1/auth/me` | Bearer | Current authenticated user, profile, and community memberships | `200`, `401` |
| `GET` | `/api/v1/auth/google/config` | Public | Google OIDC client availability | `200`, `429` |
| `GET` | `/api/v1/auth/google/start` | Public | Start Google OIDC PKCE flow (`handoff_challenge`) | `302`, `422`, `503` |
| `GET` | `/api/v1/auth/google/callback` | Public | Google OIDC provider callback | `302`, `400` |
| `POST` | `/api/v1/auth/google/complete` | Public | Exchange `grant` + `verifier` for MiTicketing session tokens | `200`, `400`, `403`, `409` |
| `GET` | `/api/v1/profiles/me` | Bearer | Get caller's personal profile and Impact summary | `200`, `401` |
| `PATCH` | `/api/v1/profiles/me` | Bearer | Update personal profile (`display_name`, `bio`, `location`, `interests`, `skills`, `visibility`) | `200`, `401`, `422` |
| `GET` | `/api/v1/profiles/:userId` | Optional | View visibility-filtered user profile | `200`, `404` |
| `GET` | `/api/v1/profiles/organiser/me` | Bearer | **[Project 5]** Get caller's `organiser_profiles` record | `200`, `401`, `404` |
| `PUT` | `/api/v1/profiles/organiser/me` | Bearer | **[Project 5]** Create or update caller's `organiser_profiles` record (`organisation_name`, `tagline`, `bio`, `website_url`, `contact_email`, `contact_phone`, `social_links`) | `200`, `401`, `422` |
| `GET` | `/api/v1/profiles/organizers/:userId` | Optional | **[Project 5]** Public organiser profile enriched with `organiser_profile` + upcoming/past published events | `200`, `404` |

---

## 3. Events, Media, Locations, Bookmarks & Event Staff

| Method | Path | Auth | Description | Status Codes |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/events/locations/nigeria` | Public | Nigerian states and LGAs reference list | `200` |
| `GET` | `/api/v1/events/categories` | Public | Event categories (`active_only` filter) | `200` |
| `GET` | `/api/v1/events` | Optional | Discover events (`q`, `category`, `location_type`, `status`, `community_id`, pagination) | `200`, `422` |
| `GET` | `/api/v1/events/nearby` | Optional | Haversine nearby event search (`lat`, `lng`, `radius_km`) | `200`, `422` |
| `POST` | `/api/v1/events` | Organizer/Admin | Create draft event in an active community | `201`, `403`, `422` |
| `GET` | `/api/v1/events/:eventId` | Optional | Get single event detail | `200`, `403`, `404` |
| `PATCH` | `/api/v1/events/:eventId` | Owner/Manager/Admin | Update event details and venue | `200`, `403`, `404`, `422` |
| `DELETE` | `/api/v1/events/:eventId` | Owner/Admin | Soft-delete event (`409` on repeat authorized delete) | `204`, `403`, `409` |
| `POST` | `/api/v1/events/:eventId/publish` | Owner/Admin | Publish event for discovery & ticketing | `200`, `403`, `409` |
| `DELETE` | `/api/v1/events/:eventId/publish` | Owner/Admin | Unpublish event | `200`, `403` |
| `POST` | `/api/v1/events/:eventId/cover-image` | Owner/Admin | Upload & sanitize JPEG/PNG/WebP cover image (`<=5MB`, `<=16MP`) | `200`, `403`, `422` |
| `DELETE` | `/api/v1/events/:eventId/cover-image` | Owner/Admin | Delete event cover image | `204`, `403` |
| `GET` | `/api/v1/events/media/local` | Signed URL | Serve HMAC-signed local cover media (`Cache-Control: private, no-store`) | `200`, `403`, `404` |
| `GET` | `/api/v1/events/:eventId/analytics` | Owner/Manager/Admin | Event ticket, attendance, contribution, badge, and Impact summary | `200`, `403` |
| `GET` / `PUT` / `DELETE` | `/api/v1/events/:eventId/bookmark` | Bearer | Check, save, or remove event bookmark (`/events/bookmarks/mine` lists saved) | `200`, `204` |
| `GET` / `POST` / `DELETE` | `/api/v1/events/:eventId/staff` (`/:staffId`) | Owner/Admin | List, assign, or revoke delegated `event_staff` (`/events/staff/mine` lists caller assignments) | `200`, `201`, `204`, `403` |

---

## 4. Ticket Types, Orders, Booking History & Organiser Bookings (incl. Project 5)

| Method | Path | Auth | Description | Status Codes |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/events/:eventId/ticket-types` | Optional | List public (or all for maintainers) ticket tiers | `200`, `404` |
| `POST` | `/api/v1/events/:eventId/ticket-types` | Owner/Admin | Create ticket tier (`name`, `price`, `currency`, `quantity`, `visibility`, `max_per_user`, `max_per_order`) | `201`, `403`, `422` |
| `PATCH` | `/api/v1/events/:eventId/ticket-types/:ticketTypeId` | Owner/Admin | Update tier (`409` if price/currency changed after tickets issued) | `200`, `403`, `409`, `422` |
| `DELETE` | `/api/v1/events/:eventId/ticket-types/:ticketTypeId` | Owner/Admin | **[Project 5]** Delete unused ticket tier (`409 Conflict` if any tickets exist) | `204`, `403`, `404`, `409` |
| `POST` | `/api/v1/events/:eventId/orders` | Bearer | Reserve ticket order with `idempotency_key` (`FOR UPDATE` inventory lock) | `201`, `409`, `422` |
| `GET` | `/api/v1/orders/me` (alias `/api/v1/reservations/me`) | Bearer | **[Project 5]** Paginated attendee booking history (`status`, `q`, `limit`, `offset`) | `200`, `401`, `422` |
| `GET` | `/api/v1/orders/:orderId` | Bearer (Owner) | **[Project 5]** Order detail with joined event, venue, payment, and tickets | `200`, `403`, `404` |
| `GET` | `/api/v1/events/:eventId/bookings` | Owner/Manager/Admin | **[Project 5]** Searchable event bookings (`status`, `ticket_type_id`, `q`) + SQL `COUNT/SUM/AVG/MIN/MAX` summary | `200`, `403`, `422` |
| `PATCH` | `/api/v1/events/:eventId/bookings/:orderId` | Owner/Manager/Admin | **[Project 5]** Update booking status (`confirmed` / `cancelled`) with atomic lock ordering & audit | `200`, `403`, `404`, `409` |
| `GET` | `/api/v1/tickets/me` | Bearer | Caller's ticket wallet | `200`, `401` |
| `GET` | `/api/v1/tickets/:ticketId` | Bearer (Holder/Maintainer) | Ticket detail + QR token + entitlements | `200`, `403`, `404` |
| `POST` | `/api/v1/tickets/:ticketId/cancel` | Bearer (Holder) | Cancel free active ticket | `200`, `409` |
| `POST` / `DELETE` | `/api/v1/tickets/:ticketId/transfers` | Bearer (Holder) | Create or revoke ticket transfer link (`GET`/`POST /tickets/transfers/:token(/claim)`) | `200`, `201`, `204`, `409` |
| `POST` | `/api/v1/events/:eventId/tickets/validate` | Owner/Staff/Admin | QR admission validation | `200`, `403`, `409` |
| `POST` | `/api/v1/events/:eventId/tickets/:ticketId/check-in` (`check-out`) | Bearer (Holder) | Ticket-linked GPS/self check-in and check-out | `200`, `403`, `422` |
| `GET`/`POST`/`PATCH` | `/api/v1/events/:eventId/entitlements` | Owner/Staff/Admin | Manage & redeem ticket entitlements (`POST /tickets/:ticketId/entitlements/:entitlementId/redemption`, `POST /events/:eventId/redemptions/validate`, `GET /events/:eventId/redemptions`) | `200`, `201`, `409` |

---

## 5. Payments & Refunds

| Method | Path | Auth | Description | Status Codes |
| --- | --- | --- | --- | --- |
| `POST` | `/api/v1/payments/initialize` | Bearer (Order owner) | Initialize provider checkout (`order_id`, `callback_url`) | `200`, `403`, `409` |
| `POST` | `/api/v1/payments/verify-reference` | Bearer (Order owner) | Server-side verify payment reference and confirm order/tickets | `200`, `403`, `409` |
| `POST` | `/api/v1/payments/verify` / `cancel` | Bearer | Verify by `payment_id` or cancel pending payment/order | `200`, `409` |
| `POST` | `/api/v1/payments/webhooks/:providerName` | Provider HMAC | Paystack/Flutterwave/Stripe signed webhook (`charge.success`, `refund.*`) | `200`, `401` |
| `GET` | `/api/v1/payments/:paymentId` | Bearer (Owner/Admin) | Retrieve payment record | `200`, `403`, `404` |
| `POST` | `/api/v1/payments/:paymentId/refund` (`tickets/:ticketId/refund`) | Owner/Admin | Whole-order or single-ticket durable refund (`Payment -> Order -> Ticket -> PaymentRefund`) | `200`, `403`, `409` |
| `POST` | `/api/v1/payments/:paymentId/reconcile` (`refunds/:refundId/reconcile`) | Owner/Admin | Authoritative provider status reconciliation (`GET /payments/refunds/me` for user refunds) | `200`, `403` |

---

## 6. Communities, Attendance, Tasks, Engagement, Recognition, Notifications & Admin

- **Communities, Platform Staff & Governance:** `/api/v1/communities/*` (discover, `/communities/me`, create, submit application, members/search/invite/role/status, membership join/leave/approve, `/communities/organizer/dashboard` & `/events`, `/communities/:communityId/analytics`), `PATCH /api/v1/admin/platform/users/:userId/role` (`super_admin`-only grant/revoke of `ops_admin` with mandatory audit reason), and `/api/v1/admin/platform/governance/*` (`super_admin` and `ops_admin` directory/inspection/history, community application review with `initial_admin_user_id` override and self-approval/self-assignment guards, `member` <-> `organizer` membership changes, and reversible moderation; post-approval Community `admin` assignment/demotion and `/admin/*` platform configuration remain `super_admin`-only).
- **Attendance:** `/api/v1/events/:eventId/attendance/*` (`check-in`, `peer-confirmations`, `peer-candidates`, `qr-verify`, `review`, `roster`, `organizer-review`) and `/api/v1/communities/:communityId/events/:eventId/attendance-config`.
- **Tasks & Opportunities:** `/api/v1/communities/:communityId/tasks`, `/api/v1/task-assignments/*` (`me`, `accept`, `start`, `submissions`, `attachments`, `verify`, `attempts`), `/api/v1/tasks/:taskId/*`, and `/api/v1/activity-opportunities/*` + `/api/v1/communities/:communityId/activity-opportunities`.
- **Engagement, Recognition, Leaderboards, Notifications, Promotions & Search:** `/api/v1/communities/:communityId/engagement/*` (`cycles`, `contributions`, `activities`, `review`), `/api/v1/admin/communities/:communityId/contribution-bands`, `/api/v1/admin/communities/:communityId/{badges,milestones,ranks,achievement-rules,definitions,badge-awards,point-rules,point-adjustments,audit-logs,notification-rules,leaderboards}`, `/api/v1/point-ceilings`, `/api/v1/admin/categories`, `/api/v1/admin/platform/{users,communities}`, `/api/v1/notifications/*`, `/api/v1/promotions/*`, `/api/v1/leaderboards/:communityId`, `/api/v1/search`, and `/api/v1/me/archive`.
