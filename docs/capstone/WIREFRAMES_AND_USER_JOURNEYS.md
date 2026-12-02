# MiTicketing — Wireframes, Page Map & User Journeys

## 1. Frontend Route & Navigation Architecture (`react-router-dom`)

All routes are declared in `frontend/src/main.jsx` inside `<BrowserRouter>` and guarded by `<ProtectedRoute>` (`frontend/src/ProtectedRoute.jsx`) while all authorization checks are enforced authoritatively by the Express backend.

```mermaid
flowchart TD
  App["AppShell (Header, Workspace Selector, Sidebar / Mobile Nav)"]
  App --> Public["Public Routes"]
  App --> AuthRoutes["Authentication & Recovery"]
  App --> Participant["Authenticated Participant Routes"]
  App --> Organiser["Organiser & Event Staff Routes"]
  App --> Admin["Community Admin & Super Admin Routes"]

  Public --> P1["/ & /discover — Event Discovery & Promotions"]
  Public --> P2["/events/:eventId — Event Details & Checkout"]
  Public --> P3["/organisers/:userId — Public Organiser Profile"]
  Public --> P4["/communities — Community Directory"]

  AuthRoutes --> A1["/login, /register, /forgot-password, /reset-password, /verify-email, /auth/google/return"]

  Participant --> U1["/bookings — Reservation & Booking History"]
  Participant --> U2["/wallet & /tickets/:ticketId — QR Tickets, Offline Wallet, Transfers, Refunds"]
  Participant --> U3["/attendance, /tasks, /opportunities, /recognition, /notifications, /profile"]

  Organiser --> O1["/organiser/profile — Organiser Profile Setup"]
  Organiser --> O2["/organiser/events — Events & Ticket Tier CRUD (incl. DELETE)"]
  Organiser --> O3["/organiser/events/:eventId/bookings — SQL Revenue Summary & Attendee Bookings"]
  Organiser --> O4["/organiser/dashboard, /organiser/attendance, /organiser/review, /organiser/tasks, /organiser/redemption"]

  Admin --> M1["/organiser/members — Member Directory & Role/Status Controls"]
  Admin --> M2["/admin/rules, /admin/bands, /admin/recognition, /admin/leaderboards, /admin/adjustments, /admin/notifications, /admin/analytics, /admin/audit"]
  Admin --> M3["/admin/platform — Super Admin Governance, Categories, Ceilings & Cycles"]
```

---

## 2. Core Page Wireframes

### 2.1 Event Discovery & Event Detail (`/discover`, `/events/:eventId`)

```text
+------------------------------------------------------------------------+
| [MiTicketing]  Workspace: [Public Discovery v]      [Bookings] [Wallet] |
+------------------------------------------------------------------------+
| Search: [______________________]  Category: [All v]  Near me: [Locate] |
|                                                                        |
| +-------------------------------+  +---------------------------------+ |
| | [Cover Image]  Featured       |  | [Cover Image]                   | |
| | Lagos Civic Tech Summit       |  | Community Cleanup & Mapping     | |
| | Sat, 14:00 • Ikeja, Lagos     |  | Sun, 09:00 • Abuja AMAC         | |
| | From NGN 5,000  [Save] [View] |  | Free           [Save] [View]    | |
| +-------------------------------+  +---------------------------------+ |
+------------------------------------------------------------------------+

Event Detail (/events/:eventId):
+------------------------------------------------------------------------+
| <- Back to Discover           [Bookmark]   Hosted by: [Organiser Link] |
| Lagos Civic Tech Summit — Published • Ikeja, Lagos (Map + Coordinates) |
|------------------------------------------------------------------------|
| Ticket Tiers:                                                          |
|  - Free Community Pass     NGN 0.00      25 remaining   [Get ticket]   |
|  - VIP Access              NGN 5,000.00  50 remaining   [Buy ticket]   |
+------------------------------------------------------------------------+
```

### 2.2 Participant Booking History (`/bookings`)

```text
+------------------------------------------------------------------------+
| My Bookings                                                            |
| Search: [Order ref or event title____]   Status: [All statuses v]      |
+------------------------------------------------------------------------+
| Order TV-ORD-8F2A1C   [CONFIRMED]   NGN 5,000.00   2026-12-01          |
| Lagos Civic Tech Summit • 1 ticket (VIP Access)                        |
| Payment: Paystack (verified)                    [View details] [Event] |
+------------------------------------------------------------------------+
| Order TV-ORD-3B19D0   [CANCELLED]   NGN 0.00       2026-11-28          |
| Community Cleanup & Mapping • 1 ticket (Free admission)                |
|                                                 [View details] [Event] |
+------------------------------------------------------------------------+
```

### 2.3 Organiser Profile Editor (`/organiser/profile`) & Public Profile (`/organisers/:userId`)

```text
Organiser Profile Editor (/organiser/profile):
+------------------------------------------------------------------------+
| Organiser Profile                               [View public profile]  |
|------------------------------------------------------------------------|
| Organisation Name * : [E2E Impact Organisers_________________________] |
| Tagline             : [Verified local gatherings_____________________] |
| Bio                 : [Community tech and civic programs in Lagos.___] |
| Website URL         : [https://impact.example.org____________________] |
| Contact Email       : [organiser@example.org_________________________] |
| Contact Phone       : [+2348000000000________________________________] |
| Social Links (JSON) : [{"twitter":"@impactorg"}______________________] |
|                                                [Save organiser profile]|
+------------------------------------------------------------------------+
```

### 2.4 Organiser Event Bookings & Revenue Console (`/organiser/events/:eventId/bookings`)

```text
+------------------------------------------------------------------------+
| Event Bookings — Lagos Civic Tech Summit          [<- Back to Events]  |
+------------------------------------------------------------------------+
| +---------------+ +---------------+ +---------------+ +--------------+ |
| | Total bookings| | Total revenue | | Average order | | Min / Max    | |
| |      14       | |  NGN 45,000   | |  NGN 3,214.29 | | 0.00 / 5,000 | |
| +---------------+ +---------------+ +---------------+ +--------------+ |
|                                                                        |
| Search buyer/email/ref: [____________]  Status: [All v] Tier: [All v]  |
|------------------------------------------------------------------------|
| Ref          | Buyer                 | Tier        | Status    | Act.  |
| TV-ORD-8F2A1 | Ada O. (ada@ex.com)   | VIP Access  | confirmed |[Canc.]|
| TV-ORD-3B19D | Musa K. (musa@ex.com) | Free Pass   | pending   |[Conf.]|
+------------------------------------------------------------------------+
```

---

## 3. End-to-End User Journeys

1. **Attendee Discovery -> Reservation -> Wallet -> Booking History**
   1. User registers (`POST /api/v1/auth/register`), verifies email, and signs in (`POST /api/v1/auth/login`).
   2. User browses `/discover` (`GET /api/v1/events`) or searches nearby events (`GET /api/v1/events/nearby`).
   3. User opens `/events/:eventId`, inspects public tiers (`GET /api/v1/events/:eventId/ticket-types`) and organiser profile (`/organisers/:userId`), and creates an order (`POST /api/v1/events/:eventId/orders` with `idempotency_key`).
   4. Free orders confirm immediately; paid orders initialize Paystack checkout (`POST /api/v1/payments/initialize`) and return via `/payment/return` (`POST /api/v1/payments/verify-reference`).
   5. User views reservations in `/bookings` (`GET /api/v1/orders/me` + `GET /api/v1/orders/:orderId`) and QR tickets in `/wallet` (`GET /api/v1/tickets/me`).

2. **Organiser Brand Setup -> Event & Ticket CRUD -> Attendee Bookings**
   1. Organiser configures brand profile on `/organiser/profile` (`PUT /api/v1/profiles/organiser/me`) and previews `/organisers/:userId` (`GET /api/v1/profiles/organizers/:userId`).
   2. Organiser switches workspace to their active community, creates an event (`POST /api/v1/events`), uploads a sanitized cover image (`POST /api/v1/events/:eventId/cover-image`), adds ticket tiers (`POST /api/v1/events/:eventId/ticket-types`), and deletes unused tiers (`DELETE /api/v1/events/:eventId/ticket-types/:ticketTypeId`; returns `409 Conflict` if tickets exist).
   3. Organiser publishes the event (`POST /api/v1/events/:eventId/publish`).
   4. Organiser monitors live reservations and SQL aggregate metrics (`COUNT`, `SUM`, `AVG`, `MIN`, `MAX`) at `/organiser/events/:eventId/bookings` (`GET /api/v1/events/:eventId/bookings`) and confirms pending or cancels free bookings (`PATCH /api/v1/events/:eventId/bookings/:orderId`).

3. **Admission Verification -> Attendance -> Impact & Recognition**
   1. Event staff or organiser validates a ticket QR code (`POST /api/v1/events/:eventId/tickets/validate`) or participant checks in via GPS geofence (`POST /api/v1/events/:eventId/tickets/:ticketId/check-in`).
   2. Verified attendance triggers idempotent Impact Point transactions and evaluates community badges, milestones, and rank progressions.
