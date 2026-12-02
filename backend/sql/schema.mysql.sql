-- MiTicketing MySQL 8.4 Schema (58 Tables: 57 MiTicketing Core + #58 organiser_profiles)
-- Charset: utf8mb4 / Collation: utf8mb4_unicode_ci / Engine: InnoDB

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 1;

-- 1. users
CREATE TABLE IF NOT EXISTS users (
  id CHAR(36) NOT NULL PRIMARY KEY,
  email VARCHAR(320) NOT NULL,
  password_hash VARCHAR(255) NULL,
  role VARCHAR(32) NOT NULL DEFAULT 'participant',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  email_verified_at DATETIME(6) NULL,
  last_login_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_users_email (email),
  INDEX ix_users_role_active (role, is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. profiles
CREATE TABLE IF NOT EXISTS profiles (
  id CHAR(36) NOT NULL PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  username VARCHAR(50) NOT NULL,
  display_name VARCHAR(120) NOT NULL,
  photo_url VARCHAR(2048) NULL,
  bio TEXT NULL,
  location VARCHAR(255) NULL,
  interests JSON NOT NULL DEFAULT (JSON_ARRAY()),
  skills JSON NOT NULL DEFAULT (JSON_ARRAY()),
  visibility VARCHAR(16) NOT NULL DEFAULT 'public',
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_profiles_user_id (user_id),
  UNIQUE KEY uq_profiles_username (username),
  INDEX ix_profiles_search_identity (visibility, display_name),
  CONSTRAINT fk_profiles_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. auth_sessions
CREATE TABLE IF NOT EXISTS auth_sessions (
  id CHAR(36) NOT NULL PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  token_hash VARCHAR(64) NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  revoked_at DATETIME(6) NULL,
  replaced_by_id CHAR(36) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_auth_sessions_token_hash (token_hash),
  INDEX ix_auth_sessions_user_revoked (user_id, revoked_at),
  CONSTRAINT fk_auth_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_auth_sessions_replaced_by FOREIGN KEY (replaced_by_id) REFERENCES auth_sessions(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. auth_tokens
CREATE TABLE IF NOT EXISTS auth_tokens (
  id CHAR(36) NOT NULL PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  purpose VARCHAR(24) NOT NULL,
  token_hash VARCHAR(64) NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  consumed_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_auth_tokens_token_hash (token_hash),
  INDEX ix_auth_tokens_user_purpose (user_id, purpose),
  CONSTRAINT fk_auth_tokens_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. external_identities
CREATE TABLE IF NOT EXISTS external_identities (
  id CHAR(36) NOT NULL PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  provider VARCHAR(32) NOT NULL,
  provider_subject VARCHAR(255) NOT NULL,
  provider_email VARCHAR(320) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_external_provider_subject (provider, provider_subject),
  UNIQUE KEY uq_user_external_provider (user_id, provider),
  CONSTRAINT fk_external_identities_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. google_auth_flows
CREATE TABLE IF NOT EXISTS google_auth_flows (
  id CHAR(36) NOT NULL PRIMARY KEY,
  state_hash VARCHAR(64) NOT NULL,
  browser_hash VARCHAR(64) NOT NULL,
  nonce_hash VARCHAR(64) NOT NULL,
  handoff_challenge VARCHAR(43) NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  callback_at DATETIME(6) NULL,
  consumed_at DATETIME(6) NULL,
  handoff_hash VARCHAR(64) NULL,
  provider_subject VARCHAR(255) NULL,
  provider_email VARCHAR(320) NULL,
  provider_name VARCHAR(120) NULL,
  link_failures INT NOT NULL DEFAULT 0,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_google_auth_flows_state_hash (state_hash),
  UNIQUE KEY uq_google_auth_flows_handoff_hash (handoff_hash),
  INDEX ix_google_auth_flows_expires_at (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. notification_preferences
CREATE TABLE IF NOT EXISTS notification_preferences (
  id CHAR(36) NOT NULL PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  in_app_enabled TINYINT(1) NOT NULL DEFAULT 1,
  email_enabled TINYINT(1) NOT NULL DEFAULT 1,
  push_enabled TINYINT(1) NOT NULL DEFAULT 0,
  muted_types JSON NOT NULL DEFAULT (JSON_ARRAY()),
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_notification_preference_user (user_id),
  CONSTRAINT fk_notification_preferences_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. organizations
CREATE TABLE IF NOT EXISTS organizations (
  id CHAR(36) NOT NULL PRIMARY KEY,
  owner_id CHAR(36) NOT NULL,
  name VARCHAR(160) NOT NULL,
  slug VARCHAR(100) NOT NULL,
  description TEXT NULL,
  logo_url VARCHAR(2048) NULL,
  website_url VARCHAR(2048) NULL,
  is_verified TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_organizations_slug (slug),
  INDEX ix_organizations_owner_id (owner_id),
  CONSTRAINT fk_organizations_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. communities
CREATE TABLE IF NOT EXISTS communities (
  id CHAR(36) NOT NULL PRIMARY KEY,
  organization_id CHAR(36) NOT NULL,
  name VARCHAR(160) NOT NULL,
  slug VARCHAR(100) NOT NULL,
  description TEXT NULL,
  logo_url VARCHAR(2048) NULL,
  is_public TINYINT(1) NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  lifecycle_status VARCHAR(24) NOT NULL DEFAULT 'active',
  submitted_by_id CHAR(36) NULL,
  reviewed_by_id CHAR(36) NULL,
  reviewed_at DATETIME(6) NULL,
  review_reason TEXT NULL,
  membership_access VARCHAR(24) NOT NULL DEFAULT 'invite_only',
  deleted_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_communities_slug (slug),
  INDEX ix_communities_org_active (organization_id, is_active),
  INDEX ix_communities_search_name (is_public, is_active, name),
  INDEX ix_communities_submitted_by (submitted_by_id),
  INDEX ix_communities_deleted_at (deleted_at),
  CONSTRAINT fk_communities_org FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT fk_communities_submitted_by FOREIGN KEY (submitted_by_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_communities_reviewed_by FOREIGN KEY (reviewed_by_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. memberships
CREATE TABLE IF NOT EXISTS memberships (
  id CHAR(36) NOT NULL PRIMARY KEY,
  community_id CHAR(36) NOT NULL,
  user_id CHAR(36) NOT NULL,
  role VARCHAR(16) NOT NULL DEFAULT 'member',
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  joined_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_membership_community_user (community_id, user_id),
  INDEX ix_memberships_user_status (user_id, status),
  INDEX ix_memberships_community_status (community_id, status),
  CONSTRAINT fk_memberships_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
  CONSTRAINT fk_memberships_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11. venues
CREATE TABLE IF NOT EXISTS venues (
  id CHAR(36) NOT NULL PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  address TEXT NOT NULL,
  city VARCHAR(120) NULL,
  region VARCHAR(120) NULL,
  lga VARCHAR(120) NULL,
  country_code VARCHAR(2) NOT NULL DEFAULT 'NG',
  latitude DECIMAL(9,6) NULL,
  longitude DECIMAL(9,6) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  INDEX ix_venues_city (city)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 12. events
CREATE TABLE IF NOT EXISTS events (
  id CHAR(36) NOT NULL PRIMARY KEY,
  community_id CHAR(36) NOT NULL,
  organizer_id CHAR(36) NOT NULL,
  venue_id CHAR(36) NULL,
  title VARCHAR(200) NOT NULL,
  slug VARCHAR(220) NOT NULL,
  description TEXT NOT NULL,
  cover_image_url VARCHAR(2048) NULL,
  category VARCHAR(80) NOT NULL,
  tags JSON NOT NULL DEFAULT (JSON_ARRAY()),
  contact_email VARCHAR(320) NULL,
  starts_at DATETIME(6) NOT NULL,
  ends_at DATETIME(6) NOT NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'Africa/Lagos',
  location_type VARCHAR(16) NOT NULL,
  online_url VARCHAR(2048) NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'draft',
  published_at DATETIME(6) NULL,
  geofence_enabled TINYINT(1) NOT NULL DEFAULT 0,
  geofence_radius_meters INT NULL,
  geofence_max_accuracy_meters INT NOT NULL DEFAULT 50,
  check_in_opens_at DATETIME(6) NULL,
  check_in_closes_at DATETIME(6) NULL,
  self_check_in_enabled TINYINT(1) NOT NULL DEFAULT 0,
  self_checkout_enabled TINYINT(1) NOT NULL DEFAULT 0,
  checkout_opens_at DATETIME(6) NULL,
  peer_confirmation_enabled TINYINT(1) NOT NULL DEFAULT 0,
  confirmations_required INT NOT NULL DEFAULT 0,
  organizer_verification_enabled TINYINT(1) NOT NULL DEFAULT 1,
  qr_attendance_enabled TINYINT(1) NOT NULL DEFAULT 1,
  peer_confirmation_deadline DATETIME(6) NULL,
  required_verification_methods JSON NOT NULL DEFAULT (JSON_ARRAY()),
  peer_selection_limit INT NOT NULL DEFAULT 5,
  peer_eligibility_statuses JSON NOT NULL DEFAULT (JSON_ARRAY()),
  is_suspended TINYINT(1) NOT NULL DEFAULT 0,
  deleted_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_events_slug (slug),
  INDEX ix_events_organizer_id (organizer_id),
  INDEX ix_events_category (category),
  INDEX ix_events_suspended (is_suspended),
  INDEX ix_events_discovery (status, starts_at),
  INDEX ix_events_discovery_ends (status, ends_at),
  INDEX ix_events_community_status (community_id, status),
  INDEX ix_events_search_title (status, title),
  INDEX ix_events_deleted_at (deleted_at),
  CONSTRAINT fk_events_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
  CONSTRAINT fk_events_organizer FOREIGN KEY (organizer_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_events_venue FOREIGN KEY (venue_id) REFERENCES venues(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 13. event_staff
CREATE TABLE IF NOT EXISTS event_staff (
  id CHAR(36) NOT NULL PRIMARY KEY,
  event_id CHAR(36) NOT NULL,
  user_id CHAR(36) NOT NULL,
  role VARCHAR(24) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_event_staff_event_user (event_id, user_id),
  INDEX ix_event_staff_user_active (user_id, is_active),
  CONSTRAINT fk_event_staff_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  CONSTRAINT fk_event_staff_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 14. event_bookmarks
CREATE TABLE IF NOT EXISTS event_bookmarks (
  id CHAR(36) NOT NULL PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  event_id CHAR(36) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_event_bookmark_user_event (user_id, event_id),
  CONSTRAINT fk_event_bookmarks_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_event_bookmarks_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 15. ticket_types
CREATE TABLE IF NOT EXISTS ticket_types (
  id CHAR(36) NOT NULL PRIMARY KEY,
  event_id CHAR(36) NOT NULL,
  name VARCHAR(120) NOT NULL,
  description TEXT NULL,
  price DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  currency VARCHAR(3) NOT NULL DEFAULT 'NGN',
  quantity INT NOT NULL,
  sales_start DATETIME(6) NULL,
  sales_end DATETIME(6) NULL,
  visibility VARCHAR(16) NOT NULL DEFAULT 'public',
  max_per_user INT NOT NULL DEFAULT 1,
  max_per_order INT NOT NULL DEFAULT 4,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  INDEX ix_ticket_types_event_sales (event_id, sales_start, sales_end),
  CONSTRAINT ck_ticket_type_price_nonnegative CHECK (price >= 0),
  CONSTRAINT ck_ticket_type_quantity_nonnegative CHECK (quantity >= 0),
  CONSTRAINT ck_ticket_type_max_per_user_positive CHECK (max_per_user > 0),
  CONSTRAINT ck_ticket_type_max_per_order_positive CHECK (max_per_order > 0),
  CONSTRAINT fk_ticket_types_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 16. orders
CREATE TABLE IF NOT EXISTS orders (
  id CHAR(36) NOT NULL PRIMARY KEY,
  reference VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  user_id CHAR(36) NOT NULL,
  event_id CHAR(36) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  total_amount DECIMAL(12,2) NOT NULL,
  currency VARCHAR(3) NOT NULL DEFAULT 'NGN',
  expires_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_orders_reference (reference),
  UNIQUE KEY uq_orders_idempotency_key (idempotency_key),
  INDEX ix_orders_user_status (user_id, status),
  INDEX ix_orders_event_status (event_id, status),
  CONSTRAINT fk_orders_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_orders_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 17. tickets
CREATE TABLE IF NOT EXISTS tickets (
  id CHAR(36) NOT NULL PRIMARY KEY,
  public_id VARCHAR(32) NOT NULL,
  qr_token VARCHAR(128) NOT NULL,
  event_id CHAR(36) NOT NULL,
  ticket_type_id CHAR(36) NOT NULL,
  attendee_id CHAR(36) NOT NULL,
  purchaser_id CHAR(36) NULL,
  order_id CHAR(36) NULL,
  assignment_state VARCHAR(20) NOT NULL DEFAULT 'claimed',
  status VARCHAR(24) NOT NULL DEFAULT 'reserved',
  used_at DATETIME(6) NULL,
  validated_by_id CHAR(36) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_tickets_public_id (public_id),
  UNIQUE KEY uq_tickets_qr_token (qr_token),
  INDEX ix_tickets_event_status (event_id, status),
  INDEX ix_tickets_attendee_status (attendee_id, status),
  INDEX ix_tickets_event_holder (event_id, attendee_id, ticket_type_id),
  INDEX ix_tickets_order_id (order_id),
  INDEX ix_tickets_ticket_type_id (ticket_type_id),
  CONSTRAINT fk_tickets_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE RESTRICT,
  CONSTRAINT fk_tickets_ticket_type FOREIGN KEY (ticket_type_id) REFERENCES ticket_types(id) ON DELETE RESTRICT,
  CONSTRAINT fk_tickets_attendee FOREIGN KEY (attendee_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_tickets_purchaser FOREIGN KEY (purchaser_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_tickets_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL,
  CONSTRAINT fk_tickets_validated_by FOREIGN KEY (validated_by_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 18. ticket_transfers
CREATE TABLE IF NOT EXISTS ticket_transfers (
  id CHAR(36) NOT NULL PRIMARY KEY,
  ticket_id CHAR(36) NOT NULL,
  created_by_id CHAR(36) NOT NULL,
  recipient_email VARCHAR(320) NULL,
  recipient_user_id CHAR(36) NULL,
  claim_token_hash VARCHAR(64) NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'pending',
  expires_at DATETIME(6) NOT NULL,
  claimed_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_ticket_transfers_claim_token_hash (claim_token_hash),
  INDEX ix_ticket_transfers_ticket_status (ticket_id, status),
  INDEX ix_ticket_transfers_recipient_status (recipient_email, status),
  CONSTRAINT fk_ticket_transfers_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
  CONSTRAINT fk_ticket_transfers_created_by FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_ticket_transfers_recipient_user FOREIGN KEY (recipient_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 19. entitlements
CREATE TABLE IF NOT EXISTS entitlements (
  id CHAR(36) NOT NULL PRIMARY KEY,
  event_id CHAR(36) NOT NULL,
  ticket_type_id CHAR(36) NOT NULL,
  name VARCHAR(120) NOT NULL,
  description TEXT NULL,
  quantity INT NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  redemption_mode VARCHAR(12) NOT NULL DEFAULT 'either',
  redemption_starts_at DATETIME(6) NULL,
  redemption_ends_at DATETIME(6) NULL,
  requires_check_in TINYINT(1) NOT NULL DEFAULT 1,
  requires_checkout TINYINT(1) NOT NULL DEFAULT 0,
  min_attendance_minutes INT NULL,
  requires_geofence TINYINT(1) NOT NULL DEFAULT 0,
  requires_staff_validation TINYINT(1) NOT NULL DEFAULT 1,
  one_time TINYINT(1) NOT NULL DEFAULT 1,
  max_redemptions_per_ticket INT NOT NULL DEFAULT 1,
  eligibility JSON NOT NULL DEFAULT (JSON_OBJECT()),
  created_by_id CHAR(36) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  INDEX ix_entitlements_type_active (ticket_type_id, is_active),
  INDEX ix_entitlements_event_active (event_id, is_active),
  CONSTRAINT ck_entitlement_quantity_nonnegative CHECK (quantity >= 0),
  CONSTRAINT ck_entitlement_max_redemptions_positive CHECK (max_redemptions_per_ticket >= 1),
  CONSTRAINT ck_entitlement_min_attendance_nonnegative CHECK (min_attendance_minutes IS NULL OR min_attendance_minutes >= 0),
  CONSTRAINT fk_entitlements_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  CONSTRAINT fk_entitlements_ticket_type FOREIGN KEY (ticket_type_id) REFERENCES ticket_types(id) ON DELETE CASCADE,
  CONSTRAINT fk_entitlements_created_by FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 20. ticket_entitlements
CREATE TABLE IF NOT EXISTS ticket_entitlements (
  id CHAR(36) NOT NULL PRIMARY KEY,
  ticket_id CHAR(36) NOT NULL,
  entitlement_id CHAR(36) NOT NULL,
  quantity_total INT NOT NULL DEFAULT 1,
  quantity_redeemed INT NOT NULL DEFAULT 0,
  status VARCHAR(12) NOT NULL DEFAULT 'available',
  last_redeemed_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_ticket_entitlement (ticket_id, entitlement_id),
  INDEX ix_ticket_entitlements_ticket_status (ticket_id, status),
  INDEX ix_ticket_entitlements_entitlement (entitlement_id),
  CONSTRAINT ck_ticket_entitlement_total_nonnegative CHECK (quantity_total >= 0),
  CONSTRAINT ck_ticket_entitlement_redeemed_nonnegative CHECK (quantity_redeemed >= 0),
  CONSTRAINT fk_ticket_entitlements_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
  CONSTRAINT fk_ticket_entitlements_entitlement FOREIGN KEY (entitlement_id) REFERENCES entitlements(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 21. entitlement_redemptions
CREATE TABLE IF NOT EXISTS entitlement_redemptions (
  id CHAR(36) NOT NULL PRIMARY KEY,
  ticket_entitlement_id CHAR(36) NOT NULL,
  event_id CHAR(36) NOT NULL,
  ticket_id CHAR(36) NOT NULL,
  entitlement_id CHAR(36) NOT NULL,
  holder_id CHAR(36) NOT NULL,
  code_hash VARCHAR(64) NOT NULL,
  qr_token_hash VARCHAR(64) NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'issued',
  expires_at DATETIME(6) NOT NULL,
  redeemed_at DATETIME(6) NULL,
  redeemed_by_id CHAR(36) NULL,
  redeemed_method VARCHAR(12) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_entitlement_redemptions_code_hash (code_hash),
  UNIQUE KEY uq_entitlement_redemptions_qr_token_hash (qr_token_hash),
  INDEX ix_entitlement_redemptions_code_status (code_hash, status),
  INDEX ix_entitlement_redemptions_event_status (event_id, status),
  INDEX ix_entitlement_redemptions_ticket_status (ticket_id, status),
  CONSTRAINT fk_entitlement_redemptions_te FOREIGN KEY (ticket_entitlement_id) REFERENCES ticket_entitlements(id) ON DELETE CASCADE,
  CONSTRAINT fk_entitlement_redemptions_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  CONSTRAINT fk_entitlement_redemptions_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
  CONSTRAINT fk_entitlement_redemptions_entitlement FOREIGN KEY (entitlement_id) REFERENCES entitlements(id) ON DELETE CASCADE,
  CONSTRAINT fk_entitlement_redemptions_holder FOREIGN KEY (holder_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_entitlement_redemptions_redeemed_by FOREIGN KEY (redeemed_by_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 22. payments
CREATE TABLE IF NOT EXISTS payments (
  id CHAR(36) NOT NULL PRIMARY KEY,
  order_id CHAR(36) NOT NULL,
  provider VARCHAR(32) NOT NULL,
  provider_reference VARCHAR(128) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  amount DECIMAL(12,2) NOT NULL,
  currency VARCHAR(3) NOT NULL DEFAULT 'NGN',
  verified_at DATETIME(6) NULL,
  refunded_at DATETIME(6) NULL,
  failure_reason TEXT NULL,
  provider_metadata JSON NOT NULL DEFAULT (JSON_OBJECT()),
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY ix_payments_provider_reference (provider, provider_reference),
  UNIQUE KEY uq_payments_idempotency_key (idempotency_key),
  INDEX ix_payments_order_status (order_id, status),
  CONSTRAINT fk_payments_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 23. payment_refunds
CREATE TABLE IF NOT EXISTS payment_refunds (
  id CHAR(36) NOT NULL PRIMARY KEY,
  payment_id CHAR(36) NOT NULL,
  requested_by_id CHAR(36) NOT NULL,
  scope_key VARCHAR(48) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  currency VARCHAR(3) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'requesting',
  provider_reference VARCHAR(128) NULL,
  ticket_states JSON NOT NULL DEFAULT (JSON_OBJECT()),
  error_code VARCHAR(64) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_payment_refund_scope (payment_id, scope_key),
  INDEX ix_payment_refunds_status (status),
  CONSTRAINT ck_payment_refund_positive CHECK (amount > 0),
  CONSTRAINT fk_payment_refunds_payment FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE RESTRICT,
  CONSTRAINT fk_payment_refunds_requested_by FOREIGN KEY (requested_by_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 24. attendances
CREATE TABLE IF NOT EXISTS attendances (
  id CHAR(36) NOT NULL PRIMARY KEY,
  event_id CHAR(36) NOT NULL,
  user_id CHAR(36) NOT NULL,
  ticket_id CHAR(36) NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'not_checked_in',
  checked_in_at DATETIME(6) NULL,
  checked_out_at DATETIME(6) NULL,
  duration_seconds INT NULL,
  confidence_score DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  flagged_for_review TINYINT(1) NOT NULL DEFAULT 0,
  review_reason TEXT NULL,
  review_status VARCHAR(16) NOT NULL DEFAULT 'open',
  reviewed_by_id CHAR(36) NULL,
  reviewed_at DATETIME(6) NULL,
  review_resolution VARCHAR(500) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_attendance_event_user (event_id, user_id),
  INDEX ix_attendances_event_status (event_id, status),
  INDEX ix_attendances_event_checkout (event_id, checked_out_at),
  CONSTRAINT fk_attendances_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  CONSTRAINT fk_attendances_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_attendances_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE SET NULL,
  CONSTRAINT fk_attendances_reviewed_by FOREIGN KEY (reviewed_by_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 25. attendance_verifications
CREATE TABLE IF NOT EXISTS attendance_verifications (
  id CHAR(36) NOT NULL PRIMARY KEY,
  attendance_id CHAR(36) NOT NULL,
  method VARCHAR(16) NOT NULL,
  is_valid TINYINT(1) NOT NULL,
  verified_at DATETIME(6) NOT NULL,
  verifier_id CHAR(36) NULL,
  latitude DECIMAL(9,6) NULL,
  longitude DECIMAL(9,6) NULL,
  accuracy_meters DECIMAL(8,2) NULL,
  reason VARCHAR(500) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_attendance_verification_method (attendance_id, method),
  INDEX ix_attendance_verifications_attendance_valid (attendance_id, is_valid),
  CONSTRAINT fk_attendance_verifications_attendance FOREIGN KEY (attendance_id) REFERENCES attendances(id) ON DELETE CASCADE,
  CONSTRAINT fk_attendance_verifications_verifier FOREIGN KEY (verifier_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 26. peer_confirmations
CREATE TABLE IF NOT EXISTS peer_confirmations (
  id CHAR(36) NOT NULL PRIMARY KEY,
  event_id CHAR(36) NOT NULL,
  confirmer_id CHAR(36) NOT NULL,
  subject_id CHAR(36) NOT NULL,
  decision VARCHAR(20) NOT NULL,
  suspicious TINYINT(1) NOT NULL DEFAULT 0,
  submitted_at DATETIME(6) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_peer_confirmation_pair (event_id, confirmer_id, subject_id),
  INDEX ix_peer_confirmations_subject_decision (subject_id, decision),
  CONSTRAINT fk_peer_confirmations_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  CONSTRAINT fk_peer_confirmations_confirmer FOREIGN KEY (confirmer_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_peer_confirmations_subject FOREIGN KEY (subject_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 27. tasks
CREATE TABLE IF NOT EXISTS tasks (
  id CHAR(36) NOT NULL PRIMARY KEY,
  community_id CHAR(36) NOT NULL,
  event_id CHAR(36) NULL,
  created_by_id CHAR(36) NOT NULL,
  title VARCHAR(200) NOT NULL,
  description TEXT NOT NULL,
  due_at DATETIME(6) NULL,
  priority VARCHAR(16) NOT NULL DEFAULT 'normal',
  impact_point_reward INT NOT NULL DEFAULT 0,
  reward_mode VARCHAR(16) NOT NULL DEFAULT 'legacy_rule',
  verification_required TINYINT(1) NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  is_suspended TINYINT(1) NOT NULL DEFAULT 0,
  attachments JSON NOT NULL DEFAULT (JSON_ARRAY()),
  task_type VARCHAR(32) NOT NULL DEFAULT 'general',
  task_config JSON NOT NULL DEFAULT (JSON_OBJECT()),
  required_evidence_types JSON NOT NULL DEFAULT (JSON_ARRAY('text')),
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  INDEX ix_tasks_suspended (is_suspended),
  INDEX ix_tasks_community_due (community_id, due_at),
  INDEX ix_tasks_search_title (community_id, is_active, title),
  CONSTRAINT fk_tasks_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
  CONSTRAINT fk_tasks_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  CONSTRAINT fk_tasks_created_by FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 28. task_assignments
CREATE TABLE IF NOT EXISTS task_assignments (
  id CHAR(36) NOT NULL PRIMARY KEY,
  task_id CHAR(36) NOT NULL,
  assignee_id CHAR(36) NOT NULL,
  assigned_by_id CHAR(36) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'assigned',
  accepted_at DATETIME(6) NULL,
  completed_at DATETIME(6) NULL,
  verified_at DATETIME(6) NULL,
  verified_by_id CHAR(36) NULL,
  rejection_reason TEXT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_task_assignment_assignee (task_id, assignee_id),
  INDEX ix_task_assignments_assignee_status (assignee_id, status),
  CONSTRAINT fk_task_assignments_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  CONSTRAINT fk_task_assignments_assignee FOREIGN KEY (assignee_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_task_assignments_assigned_by FOREIGN KEY (assigned_by_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_task_assignments_verified_by FOREIGN KEY (verified_by_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 29. task_submissions
CREATE TABLE IF NOT EXISTS task_submissions (
  id CHAR(36) NOT NULL PRIMARY KEY,
  assignment_id CHAR(36) NOT NULL,
  evidence_text TEXT NULL,
  evidence_url VARCHAR(2048) NULL,
  submitted_at DATETIME(6) NOT NULL,
  evidence_attachments JSON NOT NULL DEFAULT (JSON_ARRAY()),
  attachment_ids JSON NOT NULL DEFAULT (JSON_ARRAY()),
  location_evidence JSON NOT NULL DEFAULT (JSON_OBJECT()),
  answers JSON NOT NULL DEFAULT (JSON_OBJECT()),
  assessment_result JSON NOT NULL DEFAULT (JSON_OBJECT()),
  idempotency_key VARCHAR(160) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_task_submission_request (idempotency_key),
  INDEX ix_task_submissions_assignment_submitted (assignment_id, submitted_at),
  CONSTRAINT fk_task_submissions_assignment FOREIGN KEY (assignment_id) REFERENCES task_assignments(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 30. task_attachments
CREATE TABLE IF NOT EXISTS task_attachments (
  id CHAR(36) NOT NULL PRIMARY KEY,
  assignment_id CHAR(36) NOT NULL,
  owner_id CHAR(36) NOT NULL,
  object_key VARCHAR(500) NOT NULL,
  filename VARCHAR(160) NOT NULL,
  content_type VARCHAR(100) NOT NULL,
  size_bytes INT NOT NULL,
  sha256 VARCHAR(64) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_task_attachments_object_key (object_key),
  INDEX ix_task_attachments_assignment_id (assignment_id),
  INDEX ix_task_attachments_owner_id (owner_id),
  CONSTRAINT fk_task_attachments_assignment FOREIGN KEY (assignment_id) REFERENCES task_assignments(id) ON DELETE RESTRICT,
  CONSTRAINT fk_task_attachments_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 31. activity_opportunities
CREATE TABLE IF NOT EXISTS activity_opportunities (
  id CHAR(36) NOT NULL PRIMARY KEY,
  community_id CHAR(36) NOT NULL,
  created_by_id CHAR(36) NOT NULL,
  title VARCHAR(200) NOT NULL,
  description TEXT NOT NULL,
  activity_type VARCHAR(80) NOT NULL,
  dimension VARCHAR(32) NOT NULL,
  starts_at DATETIME(6) NOT NULL,
  ends_at DATETIME(6) NOT NULL,
  location VARCHAR(500) NULL,
  capacity INT NULL,
  members_only TINYINT(1) NOT NULL DEFAULT 1,
  status VARCHAR(16) NOT NULL DEFAULT 'draft',
  is_suspended TINYINT(1) NOT NULL DEFAULT 0,
  deleted_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  INDEX ix_activity_opportunities_suspended (is_suspended),
  INDEX ix_activity_opportunities_discovery (status, starts_at),
  INDEX ix_activity_opportunities_community_status (community_id, status),
  INDEX ix_activity_opportunities_deleted_at (deleted_at),
  CONSTRAINT fk_activity_opportunities_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
  CONSTRAINT fk_activity_opportunities_created_by FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 32. opportunity_registrations
CREATE TABLE IF NOT EXISTS opportunity_registrations (
  id CHAR(36) NOT NULL PRIMARY KEY,
  opportunity_id CHAR(36) NOT NULL,
  participant_id CHAR(36) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'registered',
  completed_at DATETIME(6) NULL,
  verified_at DATETIME(6) NULL,
  verified_by_id CHAR(36) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_opportunity_registration_participant (opportunity_id, participant_id),
  INDEX ix_opportunity_registrations_opportunity_status (opportunity_id, status),
  CONSTRAINT fk_opportunity_registrations_opp FOREIGN KEY (opportunity_id) REFERENCES activity_opportunities(id) ON DELETE CASCADE,
  CONSTRAINT fk_opportunity_registrations_participant FOREIGN KEY (participant_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_opportunity_registrations_verified_by FOREIGN KEY (verified_by_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 33. activities
CREATE TABLE IF NOT EXISTS activities (
  id CHAR(36) NOT NULL PRIMARY KEY,
  submission_key CHAR(36) NULL,
  community_id CHAR(36) NOT NULL,
  user_id CHAR(36) NOT NULL,
  event_id CHAR(36) NULL,
  opportunity_id CHAR(36) NULL,
  activity_type VARCHAR(80) NOT NULL,
  dimension VARCHAR(16) NOT NULL,
  description TEXT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  occurred_at DATETIME(6) NOT NULL,
  verified_by_id CHAR(36) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_activity_submission (user_id, submission_key),
  INDEX ix_activities_community_dimension (community_id, dimension),
  INDEX ix_activities_opportunity_id (opportunity_id),
  CONSTRAINT fk_activities_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
  CONSTRAINT fk_activities_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_activities_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  CONSTRAINT fk_activities_opportunity FOREIGN KEY (opportunity_id) REFERENCES activity_opportunities(id) ON DELETE SET NULL,
  CONSTRAINT fk_activities_verified_by FOREIGN KEY (verified_by_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 34. contribution_cycles
CREATE TABLE IF NOT EXISTS contribution_cycles (
  id CHAR(36) NOT NULL PRIMARY KEY,
  community_id CHAR(36) NOT NULL,
  name VARCHAR(160) NOT NULL,
  points_cap INT NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  INDEX ix_contribution_cycles_community_id (community_id),
  CONSTRAINT ck_contribution_cycle_cap CHECK (points_cap >= 0),
  CONSTRAINT fk_contribution_cycles_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 35. contributions
CREATE TABLE IF NOT EXISTS contributions (
  id CHAR(36) NOT NULL PRIMARY KEY,
  submission_key CHAR(36) NULL,
  cycle_id CHAR(36) NULL,
  community_id CHAR(36) NOT NULL,
  event_id CHAR(36) NULL,
  contributor_id CHAR(36) NOT NULL,
  contribution_type VARCHAR(20) NOT NULL,
  amount DECIMAL(14,2) NULL,
  currency VARCHAR(3) NULL,
  purpose TEXT NOT NULL,
  reference VARCHAR(128) NULL,
  occurred_at DATETIME(6) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  verified_by_id CHAR(36) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_contribution_submission (contributor_id, submission_key),
  INDEX ix_contributions_community_status (community_id, status),
  INDEX ix_contributions_cycle_id (cycle_id),
  INDEX ix_contributions_event_id (event_id),
  INDEX ix_contributions_reference (reference),
  CONSTRAINT fk_contributions_cycle FOREIGN KEY (cycle_id) REFERENCES contribution_cycles(id) ON DELETE RESTRICT,
  CONSTRAINT fk_contributions_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
  CONSTRAINT fk_contributions_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  CONSTRAINT fk_contributions_contributor FOREIGN KEY (contributor_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_contributions_verified_by FOREIGN KEY (verified_by_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 36. impact_transactions
CREATE TABLE IF NOT EXISTS impact_transactions (
  id CHAR(36) NOT NULL PRIMARY KEY,
  idempotency_key VARCHAR(160) NOT NULL,
  user_id CHAR(36) NOT NULL,
  community_id CHAR(36) NOT NULL,
  points INT NOT NULL,
  source_type VARCHAR(64) NOT NULL,
  source_id CHAR(36) NULL,
  event_id CHAR(36) NULL,
  task_id CHAR(36) NULL,
  reason TEXT NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  reversed_transaction_id CHAR(36) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_impact_transactions_idempotency_key (idempotency_key),
  INDEX ix_impact_user_status (user_id, status),
  INDEX ix_impact_community_created (community_id, created_at),
  CONSTRAINT fk_impact_transactions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_impact_transactions_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE RESTRICT,
  CONSTRAINT fk_impact_transactions_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  CONSTRAINT fk_impact_transactions_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL,
  CONSTRAINT fk_impact_transactions_reversed FOREIGN KEY (reversed_transaction_id) REFERENCES impact_transactions(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 37. badges
CREATE TABLE IF NOT EXISTS badges (
  id CHAR(36) NOT NULL PRIMARY KEY,
  community_id CHAR(36) NOT NULL,
  name VARCHAR(160) NOT NULL,
  slug VARCHAR(100) NOT NULL,
  description TEXT NULL,
  icon_url VARCHAR(2048) NULL,
  category VARCHAR(64) NOT NULL,
  requirements JSON NOT NULL DEFAULT (JSON_OBJECT()),
  reward_points INT NOT NULL DEFAULT 0,
  is_visible TINYINT(1) NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_badge_community_slug (community_id, slug),
  CONSTRAINT fk_badges_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 38. badge_awards
CREATE TABLE IF NOT EXISTS badge_awards (
  id CHAR(36) NOT NULL PRIMARY KEY,
  badge_id CHAR(36) NOT NULL,
  user_id CHAR(36) NOT NULL,
  event_id CHAR(36) NULL,
  idempotency_key VARCHAR(160) NOT NULL,
  awarded_at DATETIME(6) NOT NULL,
  awarded_by_id CHAR(36) NULL,
  revoked_at DATETIME(6) NULL,
  revoke_reason TEXT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_badge_award_user (badge_id, user_id),
  UNIQUE KEY uq_badge_awards_idempotency_key (idempotency_key),
  INDEX ix_badge_awards_event_id (event_id),
  CONSTRAINT fk_badge_awards_badge FOREIGN KEY (badge_id) REFERENCES badges(id) ON DELETE RESTRICT,
  CONSTRAINT fk_badge_awards_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_badge_awards_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  CONSTRAINT fk_badge_awards_awarded_by FOREIGN KEY (awarded_by_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 39. milestones
CREATE TABLE IF NOT EXISTS milestones (
  id CHAR(36) NOT NULL PRIMARY KEY,
  community_id CHAR(36) NOT NULL,
  name VARCHAR(160) NOT NULL,
  slug VARCHAR(100) NOT NULL,
  description TEXT NULL,
  icon_url VARCHAR(2048) NULL,
  reward_points INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_milestone_community_slug (community_id, slug),
  CONSTRAINT fk_milestones_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 40. milestone_requirements
CREATE TABLE IF NOT EXISTS milestone_requirements (
  id CHAR(36) NOT NULL PRIMARY KEY,
  milestone_id CHAR(36) NOT NULL,
  metric VARCHAR(80) NOT NULL,
  operator VARCHAR(16) NOT NULL,
  threshold INT NOT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_milestone_requirement_metric (milestone_id, metric),
  CONSTRAINT fk_milestone_requirements_milestone FOREIGN KEY (milestone_id) REFERENCES milestones(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 41. milestone_awards
CREATE TABLE IF NOT EXISTS milestone_awards (
  id CHAR(36) NOT NULL PRIMARY KEY,
  milestone_id CHAR(36) NOT NULL,
  user_id CHAR(36) NOT NULL,
  idempotency_key VARCHAR(160) NOT NULL,
  awarded_at DATETIME(6) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_milestone_award_user (milestone_id, user_id),
  UNIQUE KEY uq_milestone_awards_idempotency_key (idempotency_key),
  CONSTRAINT fk_milestone_awards_milestone FOREIGN KEY (milestone_id) REFERENCES milestones(id) ON DELETE RESTRICT,
  CONSTRAINT fk_milestone_awards_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 42. ranks
CREATE TABLE IF NOT EXISTS ranks (
  id CHAR(36) NOT NULL PRIMARY KEY,
  community_id CHAR(36) NOT NULL,
  name VARCHAR(120) NOT NULL,
  slug VARCHAR(100) NOT NULL,
  description TEXT NULL,
  icon_url VARCHAR(2048) NULL,
  minimum_points INT NOT NULL DEFAULT 0,
  sort_order INT NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_rank_community_slug (community_id, slug),
  CONSTRAINT fk_ranks_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 43. rank_requirements
CREATE TABLE IF NOT EXISTS rank_requirements (
  id CHAR(36) NOT NULL PRIMARY KEY,
  rank_id CHAR(36) NOT NULL,
  requirement_type VARCHAR(40) NOT NULL,
  reference_id CHAR(36) NULL,
  threshold INT NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_rank_requirement (rank_id, requirement_type, reference_id),
  CONSTRAINT fk_rank_requirements_rank FOREIGN KEY (rank_id) REFERENCES ranks(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 44. rank_progressions
CREATE TABLE IF NOT EXISTS rank_progressions (
  id CHAR(36) NOT NULL PRIMARY KEY,
  rank_id CHAR(36) NOT NULL,
  user_id CHAR(36) NOT NULL,
  community_id CHAR(36) NOT NULL,
  achieved_at DATETIME(6) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_rank_progression_rank_user (rank_id, user_id),
  CONSTRAINT fk_rank_progressions_rank FOREIGN KEY (rank_id) REFERENCES ranks(id) ON DELETE CASCADE,
  CONSTRAINT fk_rank_progressions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_rank_progressions_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 45. achievement_rules
CREATE TABLE IF NOT EXISTS achievement_rules (
  id CHAR(36) NOT NULL PRIMARY KEY,
  community_id CHAR(36) NOT NULL,
  name VARCHAR(160) NOT NULL,
  slug VARCHAR(100) NOT NULL,
  description TEXT NULL,
  condition_tree JSON NOT NULL DEFAULT (JSON_OBJECT()),
  reward_definition JSON NOT NULL DEFAULT (JSON_OBJECT()),
  version VARCHAR(32) NOT NULL DEFAULT '1',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_achievement_rule_slug (community_id, slug),
  CONSTRAINT fk_achievement_rules_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 46. achievement_awards
CREATE TABLE IF NOT EXISTS achievement_awards (
  id CHAR(36) NOT NULL PRIMARY KEY,
  rule_id CHAR(36) NOT NULL,
  user_id CHAR(36) NOT NULL,
  community_id CHAR(36) NOT NULL,
  awarded_at DATETIME(6) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_achievement_award_rule_user (rule_id, user_id),
  CONSTRAINT fk_achievement_awards_rule FOREIGN KEY (rule_id) REFERENCES achievement_rules(id) ON DELETE CASCADE,
  CONSTRAINT fk_achievement_awards_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_achievement_awards_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 47. event_categories
CREATE TABLE IF NOT EXISTS event_categories (
  id CHAR(36) NOT NULL PRIMARY KEY,
  slug VARCHAR(80) NOT NULL,
  name VARCHAR(120) NOT NULL,
  description TEXT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_event_categories_slug (slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 48. point_rules (partial unique global active rule via generated column)
CREATE TABLE IF NOT EXISTS point_rules (
  id CHAR(36) NOT NULL PRIMARY KEY,
  community_id CHAR(36) NULL,
  source_type VARCHAR(64) NOT NULL,
  points INT NOT NULL,
  max_awards_per_user INT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  active_global_source VARCHAR(64) GENERATED ALWAYS AS (
    CASE WHEN community_id IS NULL AND is_active = 1 THEN source_type ELSE NULL END
  ) VIRTUAL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_point_rule_community_source (community_id, source_type),
  UNIQUE KEY uq_active_global_point_rule (active_global_source),
  CONSTRAINT fk_point_rules_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 49. point_ceilings
CREATE TABLE IF NOT EXISTS point_ceilings (
  id CHAR(36) NOT NULL PRIMARY KEY,
  source_type VARCHAR(64) NOT NULL,
  maximum_points INT NOT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_point_ceilings_source_type (source_type),
  CONSTRAINT ck_point_ceiling_nonnegative CHECK (maximum_points >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 50. contribution_bands
CREATE TABLE IF NOT EXISTS contribution_bands (
  id CHAR(36) NOT NULL PRIMARY KEY,
  community_id CHAR(36) NULL,
  currency VARCHAR(3) NOT NULL DEFAULT 'NGN',
  minimum_amount DECIMAL(14,2) NOT NULL,
  maximum_amount DECIMAL(14,2) NULL,
  points INT NOT NULL,
  per_user_period_cap INT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_contribution_band (community_id, currency, minimum_amount),
  CONSTRAINT fk_contribution_bands_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 51. notification_rules
CREATE TABLE IF NOT EXISTS notification_rules (
  id CHAR(36) NOT NULL PRIMARY KEY,
  community_id CHAR(36) NOT NULL,
  notification_type VARCHAR(64) NOT NULL,
  in_app_enabled TINYINT(1) NOT NULL DEFAULT 1,
  email_enabled TINYINT(1) NOT NULL DEFAULT 0,
  push_enabled TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_notification_rule_community_type (community_id, notification_type),
  CONSTRAINT fk_notification_rules_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 52. notifications
CREATE TABLE IF NOT EXISTS notifications (
  id CHAR(36) NOT NULL PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  notification_type VARCHAR(64) NOT NULL,
  title VARCHAR(200) NOT NULL,
  message TEXT NOT NULL,
  payload JSON NOT NULL DEFAULT (JSON_OBJECT()),
  deduplication_key VARCHAR(200) NULL,
  read_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_notifications_deduplication_key (deduplication_key),
  INDEX ix_notifications_user_read (user_id, read_at),
  CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 53. audit_logs
CREATE TABLE IF NOT EXISTS audit_logs (
  id CHAR(36) NOT NULL PRIMARY KEY,
  actor_id CHAR(36) NULL,
  community_id CHAR(36) NULL,
  action VARCHAR(100) NOT NULL,
  target_type VARCHAR(80) NOT NULL,
  target_id CHAR(36) NULL,
  metadata_json JSON NOT NULL DEFAULT (JSON_OBJECT()),
  occurred_at DATETIME(6) NOT NULL,
  INDEX ix_audit_target (target_type, target_id),
  INDEX ix_audit_occurred_at (occurred_at),
  CONSTRAINT fk_audit_logs_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_audit_logs_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 54. leaderboards
CREATE TABLE IF NOT EXISTS leaderboards (
  id CHAR(36) NOT NULL PRIMARY KEY,
  community_id CHAR(36) NOT NULL,
  event_id CHAR(36) NULL,
  name VARCHAR(160) NOT NULL,
  slug VARCHAR(100) NOT NULL,
  metric VARCHAR(64) NOT NULL,
  period VARCHAR(32) NOT NULL,
  max_entries INT NOT NULL DEFAULT 100,
  is_enabled TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_leaderboard_community_slug (community_id, slug),
  CONSTRAINT fk_leaderboards_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
  CONSTRAINT fk_leaderboards_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 55. scheduled_notifications
CREATE TABLE IF NOT EXISTS scheduled_notifications (
  id CHAR(36) NOT NULL PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  community_id CHAR(36) NULL,
  notification_type VARCHAR(64) NOT NULL,
  title VARCHAR(200) NOT NULL,
  message TEXT NOT NULL,
  payload JSON NOT NULL DEFAULT (JSON_OBJECT()),
  idempotency_key VARCHAR(200) NOT NULL,
  scheduled_at DATETIME(6) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  attempt_count INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 3,
  next_attempt_at DATETIME(6) NULL,
  claimed_at DATETIME(6) NULL,
  delivered_at DATETIME(6) NULL,
  last_error TEXT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_scheduled_notifications_idempotency_key (idempotency_key),
  INDEX ix_scheduled_notifications_due (status, scheduled_at),
  INDEX ix_scheduled_notifications_tenant (community_id, status),
  CONSTRAINT fk_scheduled_notifications_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_scheduled_notifications_community FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 56. promotions
CREATE TABLE IF NOT EXISTS promotions (
  id CHAR(36) NOT NULL PRIMARY KEY,
  content_type VARCHAR(20) NOT NULL,
  content_id CHAR(36) NOT NULL,
  classification VARCHAR(12) NOT NULL,
  surface VARCHAR(24) NOT NULL,
  starts_at DATETIME(6) NOT NULL,
  ends_at DATETIME(6) NOT NULL,
  priority INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 0,
  created_by_id CHAR(36) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  INDEX ix_promotions_delivery (surface, is_active, starts_at, ends_at),
  CONSTRAINT ck_promotion_schedule CHECK (ends_at > starts_at),
  CONSTRAINT ck_promotion_classification CHECK (classification IN ('featured', 'sponsored')),
  CONSTRAINT ck_promotion_content_type CHECK (content_type IN ('community', 'event', 'opportunity', 'task')),
  CONSTRAINT ck_promotion_surface CHECK (surface IN ('home', 'discover', 'event-detail', 'opportunities', 'communities', 'tasks')),
  CONSTRAINT fk_promotions_created_by FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 57. personal_archives
CREATE TABLE IF NOT EXISTS personal_archives (
  id CHAR(36) NOT NULL PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  item_type VARCHAR(24) NOT NULL,
  item_id CHAR(36) NOT NULL,
  archived_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_personal_archive_owner_item (user_id, item_type, item_id),
  INDEX ix_personal_archive_owner_type (user_id, item_type),
  CONSTRAINT ck_personal_archive_type CHECK (item_type IN ('notification', 'ticket', 'task', 'opportunity')),
  CONSTRAINT fk_personal_archives_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 58. organiser_profiles (TECH4YOUTH Project 5 Extension)
CREATE TABLE IF NOT EXISTS organiser_profiles (
  id CHAR(36) NOT NULL PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  organisation_name VARCHAR(160) NOT NULL,
  tagline VARCHAR(240) NULL,
  bio TEXT NULL,
  website_url VARCHAR(2048) NULL,
  contact_email VARCHAR(320) NULL,
  contact_phone VARCHAR(40) NULL,
  logo_url VARCHAR(2048) NULL,
  banner_url VARCHAR(2048) NULL,
  social_links JSON NOT NULL DEFAULT (JSON_OBJECT()),
  is_verified TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_organiser_profiles_user (user_id),
  INDEX ix_organiser_profiles_org_name (organisation_name),
  CONSTRAINT fk_organiser_profiles_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
