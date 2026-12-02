# MiTicketing — Project Proposal (TECH4YOUTH Capstone Project 5)

## 1. Application Name & Overview

**Application Name:** **MiTicketing** (Micro Impacts Ticketing; short name MIT)  
**Tagline:** *Every Ripple Counts.*  
**Brand promise:** Every event, every member, every contribution and every impact matters.  
**Capstone Alignment:** **Project 5 — Event Management and Ticket Booking System** (extended with community governance, verified attendance, tasks, contributions, Impact Points, and recognition).

MiTicketing is a mobile-first, multi-tenant full-stack web platform built with **React + Vite (JavaScript + `react-router-dom`)**, **Node.js + Express.js**, and **MySQL 8.4 (`mysql2/promise` with direct parameterised SQL queries)**. It enables event organisers and community administrators to publish events, configure ticket tiers, manage bookings and revenue aggregates, validate admission via QR codes and geofenced attendance, and reward verified community participation.

MiTicketing is a unified platform that records, measures and recognises every member's participation, effort and contribution, turning individual actions into measurable collective impact. Every member's activity creates a measurable ripple:

- Attending an event earns participation records.
- Volunteering records hours contributed.
- Completing a training programme records achievements.
- Organising an event records leadership contributions.
- Mentoring someone records knowledge-sharing contributions.
- Participating in community projects records impact.

---

## 2. Problem Statement

Community organisers and event hosts often manage event discovery, ticket sales, attendee verification, refunds, and volunteer engagement across disconnected spreadsheets, chat groups, and form tools. That fragmentation leads to:

1. **Oversold or inconsistent ticket inventory** when concurrent reservations are not protected by database row-level locking.
2. **Opaque attendee and booking visibility** for organisers who lack real-time reservation search, tier filters, and revenue summaries.
3. **Weak organiser identity** when attendees cannot inspect a dedicated public organiser profile with verified contact information and event history.
4. **Manual, unverified attendance & engagement tracking** with no unified audit trail linking admission, contributions, and recognition.

---

## 3. Objectives

1. **Full Event & Ticket Lifecycle Management:** Allow authorised organisers to create, edit, publish/unpublish, soft-delete, and configure events, venues (including Nigerian LGA location data and Leaflet/Mapbox map pin selection), cover media, and ticket tiers (`GET`, `POST`, `PATCH`, `DELETE`).
2. **Concurrency-Safe Ticket Reservation & Booking History:** Enforce transactional `SELECT ... FOR UPDATE` row locking (`Payment -> Order -> Ticket -> PaymentRefund`) to prevent overselling and double refunds, while giving attendees a searchable booking/reservation history (`/bookings` and `/orders/:orderId`).
3. **Organiser Brand Identity & Booking Operations:** Provide dedicated `1:1` `organiser_profiles` management (`/organiser/profile` and public `/organisers/:userId`) and an organiser booking console (`/organiser/events/:eventId/bookings`) backed by live SQL aggregates (`COUNT`, `SUM`, `AVG`, `MIN`, `MAX`).
4. **Security & Multi-Tenant Governance:** Enforce server-side `bcrypt` password hashing, HS256 JWT tokens bound to revocable `auth_sessions`, Google OIDC PKCE sign-in, CSRF cookie validation, rate limiting, Zod validation, and role-based access control (`participant`, `organizer`, `admin`, `super_admin`, plus event-scoped `event_staff`).
5. **Verified Attendance, Tasks, Impact & Recognition:** Support GPS geofenced check-in/out, QR validation, peer confirmations, task submissions/quizzes, contribution cycles, append-only Impact Points ledger, badges, milestones, ranks, leaderboards, notifications, and promotions.

---

## 4. Target Users & Roles

| Role / Scope | Primary Responsibilities | Key Routes & Surfaces |
| --- | --- | --- |
| **Public / Unauthenticated Visitor** | Browse published events, nearby events, public communities, and public organiser profiles; register, verify email, or reset password | `/`, `/discover`, `/events/:eventId`, `/organisers/:userId`, `/communities`, `/login`, `/register` |
| **Attendee / Participant** | Reserve free or paid tickets, view booking history, access QR wallet & offline encrypted tickets, transfer/cancel/refund tickets, check in, complete tasks & opportunities | `/bookings`, `/wallet`, `/tickets/:ticketId`, `/attendance`, `/tasks`, `/opportunities`, `/recognition`, `/notifications`, `/profile` |
| **Event Staff (`event_staff`)** | Perform delegated check-in, QR ticket validation, entitlement redemption, and event booking management (`manager` / `staff` / `validator`) | `/events/staff/mine`, `/organiser/redemption`, `/organiser/attendance` |
| **Organiser (`organizer` community role / event owner)** | Manage organiser profile, create/publish events, CRUD ticket tiers (`POST`/`PATCH`/`DELETE`), inspect attendee bookings & revenue aggregates, review attendance & tasks | `/organiser/profile`, `/organiser/dashboard`, `/organiser/events`, `/organiser/events/:eventId/bookings`, `/organiser/review`, `/organiser/tasks` |
| **Community Administrator (`admin`)** | Manage community lifecycle, members & invitations, point rules, contribution bands, recognition definitions, leaderboards, notification rules, analytics, and audit logs | `/organiser/members`, `/admin/rules`, `/admin/bands`, `/admin/recognition`, `/admin/leaderboards`, `/admin/adjustments`, `/admin/analytics`, `/admin/audit` |
| **Platform Super Administrator (`super_admin`)** | Review community applications, moderate users/communities/events/tasks, configure global event categories, point ceilings, contribution cycles, and promotions | `/admin/platform` |

---

## 5. Technology Stack Summary

| Layer | Technology |
| --- | --- |
| **Frontend** | React 19 (JavaScript `.jsx`/`.js`), Vite, `react-router-dom` v7, Leaflet, QRCode, PWA Service Worker + Web Crypto offline wallet |
| **Backend** | Node.js 24 (`ESM`), Express.js (`routes/`, `controllers/`, `middleware/`, `services/`, `integrations/`), Zod, `bcryptjs`, `jsonwebtoken`, `multer`, `sharp`, `google-auth-library`, `nodemailer`, `ioredis`, `@aws-sdk/client-s3` |
| **Database** | MySQL 8.4 via `mysql2/promise` with direct parameterised `?` SQL queries (58 InnoDB tables in `backend/sql/schema.mysql.sql`), plus a `node:sqlite` test bridge for offline unit/E2E suites |
| **Payments & Integrations** | Paystack (authoritative webhook + verification + refunds), Flutterwave/Stripe/Test adapters, SMTP/Memory email, Local signed/S3 media storage |
| **Testing & CI** | `node --test` (backend suites + Python-vs-Node differential parity suite), ESLint, Vite build + chunk size check, Playwright Chromium E2E, GitHub Actions (`mysql:8.4` service) |
