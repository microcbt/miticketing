# MiTicketing — MySQL Database Design & ERD

## 1. Architecture & Connection Model

- **Engine:** MySQL 8.4 (`InnoDB`, `utf8mb4` / `utf8mb4_unicode_ci`), defined in `backend/sql/schema.mysql.sql` (**58 tables**).
- **Driver:** `mysql2/promise` connection pool (`backend/src/config/db.js`) executing **direct parameterised SQL (`?` placeholders)** across all controllers and services—no ORM layer.
- **Transactional Integrity:** Critical reservation, payment, and refund transitions acquire `SELECT ... FOR UPDATE` locks in strict global order **`Payment -> Order -> Ticket -> PaymentRefund`** inside `BEGIN / COMMIT / ROLLBACK` transactions with `SAVEPOINT` support for idempotent reward writes.
- **Local Test Bridge:** When `DB_CLIENT=sqlite` is set in automated test/E2E runs, `backend/src/config/db.js` adapts the same parameterised `?` queries onto Node 24's `node:sqlite` with `PRAGMA foreign_keys = ON`.

---

## 2. Entity-Relationship Diagram (Core Project 5 + MiTicketing Entities)

```mermaid
erDiagram
  users ||--o| profiles : "1:1 user_id"
  users ||--o| organiser_profiles : "1:1 user_id (Project 5)"
  users ||--o{ auth_sessions : "1:N"
  users ||--o{ organizations : "owns"
  organizations ||--o{ communities : "1:N"
  communities ||--o{ memberships : "1:N"
  users ||--o{ memberships : "1:N (M:N users-communities)"

  communities ||--o{ events : "1:N"
  venues ||--o{ events : "1:N optional"
  users ||--o{ events : "organizes"
  events ||--o{ event_staff : "1:N"
  events ||--o{ event_bookmarks : "1:N"
  events ||--o{ ticket_types : "1:N"
  events ||--o{ orders : "1:N"

  orders ||--o{ tickets : "1:N"
  ticket_types ||--o{ tickets : "1:N"
  orders ||--o{ payments : "1:N"
  payments ||--o{ payment_refunds : "1:N"
  tickets ||--o{ ticket_transfers : "1:N"

  events ||--o{ attendances : "1:N"
  attendances ||--o{ attendance_verifications : "1:N"
  attendances ||--o{ peer_confirmations : "1:N"

  communities ||--o{ tasks : "1:N"
  tasks ||--o{ task_assignments : "1:N"
  communities ||--o{ contribution_cycles : "1:N"
  contribution_cycles ||--o{ contributions : "1:N"
  users ||--o{ impact_transactions : "1:N"
  communities ||--o{ badges : "1:N"
  badges ||--o{ badge_awards : "1:N"
```

---

## 3. Complete 58-Table Inventory (`backend/sql/schema.mysql.sql`)

| Domain | Tables |
| --- | --- |
| **Auth, Sessions & Profiles (7)** | `users`, `profiles`, `organiser_profiles` *(Project 5)*, `auth_sessions`, `auth_tokens`, `external_identities`, `google_auth_flows`, `notification_preferences` *(8 total incl. prefs)* |
| **Communities & Governance (3)** | `organizations`, `communities`, `memberships` |
| **Events, Venues & Staff (4)** | `venues`, `events`, `event_staff`, `event_bookmarks` |
| **Ticketing, Orders & Entitlements (7)** | `ticket_types`, `orders`, `tickets`, `ticket_transfers`, `entitlements`, `ticket_entitlements`, `entitlement_redemptions` |
| **Payments & Refunds (2)** | `payments`, `payment_refunds` |
| **Attendance & Verification (3)** | `attendances`, `attendance_verifications`, `peer_confirmations` |
| **Tasks & Evidence (4)** | `tasks`, `task_assignments`, `task_submissions`, `task_attachments` |
| **Opportunities, Activities & Contributions (5)** | `activity_opportunities`, `opportunity_registrations`, `activities`, `contribution_cycles`, `contributions` |
| **Impact, Recognition & Rules (9)** | `impact_transactions`, `badges`, `badge_awards`, `milestones`, `milestone_requirements`, `milestone_awards`, `ranks`, `rank_requirements`, `rank_progressions`, `achievement_rules`, `achievement_awards` *(11 total)* |
| **Configuration, Notifications, Audit & Promotions (10)** | `event_categories`, `point_rules`, `point_ceilings`, `contribution_bands`, `notification_rules`, `notifications`, `audit_logs`, `leaderboards`, `scheduled_notifications`, `promotions`, `personal_archives` *(11 total)* |

*(Total across all domains: **58 tables**.)*

---

## 4. Key Project 5 Table Definitions

### 4.1 `organiser_profiles` (1:1 with `users`)

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `CHAR(36)` | `PRIMARY KEY` |
| `user_id` | `CHAR(36)` | `NOT NULL`, `UNIQUE KEY uq_organiser_profiles_user`, `FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE` |
| `organisation_name` | `VARCHAR(160)` | `NOT NULL`, `INDEX ix_organiser_profiles_org_name` |
| `tagline` | `VARCHAR(240)` | `NULL` |
| `bio` | `TEXT` | `NULL` |
| `website_url` | `VARCHAR(2048)` | `NULL` |
| `contact_email` | `VARCHAR(320)` | `NULL` |
| `contact_phone` | `VARCHAR(40)` | `NULL` |
| `logo_url`, `banner_url` | `VARCHAR(2048)` | `NULL` |
| `social_links` | `JSON` | `NOT NULL DEFAULT (JSON_OBJECT())` |
| `is_verified` | `TINYINT(1)` | `NOT NULL DEFAULT 0` |
| `created_at`, `updated_at` | `DATETIME(6)` | `NOT NULL` |

### 4.2 `orders`, `ticket_types`, `tickets`, `payments` (Core Booking Relations)

- `ticket_types`: `id` PK, `event_id` FK -> `events(id) ON DELETE CASCADE`, `price DECIMAL(12,2) CHECK (price >= 0)`, `quantity INT CHECK (quantity >= 0)`, `max_per_user > 0`, `max_per_order > 0`.
- `orders`: `id` PK, `reference` UNIQUE, `idempotency_key` UNIQUE, `user_id` FK -> `users(id) ON DELETE RESTRICT`, `event_id` FK -> `events(id) ON DELETE RESTRICT`, `status` (`pending` / `confirmed` / `cancelled` / `refunded` / `expired`), `total_amount DECIMAL(12,2)`.
- `tickets`: `id` PK, `public_id` UNIQUE, `qr_token` UNIQUE, `event_id`, `ticket_type_id`, `attendee_id`, `purchaser_id`, `order_id` (`ON DELETE SET NULL`), `status`.
- `payments`: `id` PK, `order_id` FK -> `orders(id) ON DELETE RESTRICT`, `provider_reference` UNIQUE, `status`, `amount DECIMAL(12,2)`.

---

## 5. Showcase Direct SQL Queries (Used in Backend Controllers)

### 5.1 Attendee Booking History (`JOIN`, `WHERE ... LIKE`, `ORDER BY`, `LIMIT/OFFSET`)
```sql
SELECT orders.id, orders.reference, orders.status, orders.total_amount, orders.currency,
       orders.expires_at, orders.created_at, orders.updated_at,
       events.id AS event_id, events.title AS event_title, events.slug AS event_slug,
       events.starts_at AS event_starts_at, events.ends_at AS event_ends_at,
       events.location_type AS event_location_type, events.cover_image_url AS event_cover_image_url,
       venues.name AS venue_name, venues.city AS venue_city, venues.region AS venue_region,
       communities.id AS community_id, communities.name AS community_name
FROM orders
INNER JOIN events ON events.id = orders.event_id
LEFT JOIN venues ON venues.id = events.venue_id
LEFT JOIN communities ON communities.id = events.community_id
WHERE orders.user_id = ?
  AND (LOWER(orders.reference) LIKE ? ESCAPE '\' OR LOWER(events.title) LIKE ? ESCAPE '\')
ORDER BY orders.created_at DESC, orders.id DESC
LIMIT ? OFFSET ?;
```

### 5.2 Organiser Booking & Revenue Aggregates (`COUNT`, `SUM`, `AVG`, `MIN`, `MAX`)
```sql
SELECT COUNT(*) AS total_bookings,
       COALESCE(SUM(CASE WHEN status = 'confirmed' THEN 1 ELSE 0 END), 0) AS confirmed_bookings,
       COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_bookings,
       COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) AS cancelled_bookings,
       COALESCE(SUM(CASE WHEN status = 'refunded' THEN 1 ELSE 0 END), 0) AS refunded_bookings,
       COALESCE(SUM(CASE WHEN status = 'expired' THEN 1 ELSE 0 END), 0) AS expired_bookings,
       COALESCE(SUM(CASE WHEN status = 'confirmed' THEN total_amount ELSE 0 END), 0) AS total_revenue,
       COALESCE(AVG(total_amount), 0) AS average_order_amount,
       COALESCE(MIN(total_amount), 0) AS min_order_amount,
       COALESCE(MAX(total_amount), 0) AS max_order_amount
FROM orders
WHERE event_id = ?;
```

### 5.3 Safe Ticket Type Deletion Guard (`DELETE` blocked with `409 Conflict` if tickets exist)
```sql
SELECT COUNT(*) AS total FROM tickets WHERE ticket_type_id = ?;
-- Only executed when total = 0:
DELETE FROM ticket_types WHERE id = ? AND event_id = ?;
```
