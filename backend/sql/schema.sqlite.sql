-- MiTicketing SQLite 3.x Schema (58 Tables: 57 MiTicketing Core + #58 organiser_profiles)
-- Used in NODE_ENV=test and offline local E2E via node:sqlite DatabaseSync

PRAGMA foreign_keys = ON;

-- 1. users
CREATE TABLE IF NOT EXISTS users (
  id TEXT NOT NULL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NULL,
  role TEXT NOT NULL DEFAULT 'participant',
  is_active INTEGER NOT NULL DEFAULT 1,
  email_verified_at TEXT NULL,
  last_login_at TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_users_role_active ON users (role, is_active);

-- 2. profiles
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  photo_url TEXT NULL,
  bio TEXT NULL,
  location TEXT NULL,
  interests TEXT NOT NULL DEFAULT '[]',
  skills TEXT NOT NULL DEFAULT '[]',
  visibility TEXT NOT NULL DEFAULT 'public',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_profiles_search_identity ON profiles (visibility, display_name);

-- 3. auth_sessions
CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  revoked_at TEXT NULL,
  replaced_by_id TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (replaced_by_id) REFERENCES auth_sessions(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_auth_sessions_user_revoked ON auth_sessions (user_id, revoked_at);

-- 4. auth_tokens
CREATE TABLE IF NOT EXISTS auth_tokens (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL,
  purpose TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  consumed_at TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_auth_tokens_user_purpose ON auth_tokens (user_id, purpose);

-- 5. external_identities
CREATE TABLE IF NOT EXISTS external_identities (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_subject TEXT NOT NULL,
  provider_email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_external_provider_subject UNIQUE (provider, provider_subject),
  CONSTRAINT uq_user_external_provider UNIQUE (user_id, provider),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 6. google_auth_flows
CREATE TABLE IF NOT EXISTS google_auth_flows (
  id TEXT NOT NULL PRIMARY KEY,
  state_hash TEXT NOT NULL UNIQUE,
  browser_hash TEXT NOT NULL,
  nonce_hash TEXT NOT NULL,
  handoff_challenge TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  callback_at TEXT NULL,
  consumed_at TEXT NULL,
  handoff_hash TEXT NULL UNIQUE,
  provider_subject TEXT NULL,
  provider_email TEXT NULL,
  provider_name TEXT NULL,
  link_failures INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_google_auth_flows_expires_at ON google_auth_flows (expires_at);

-- 7. notification_preferences
CREATE TABLE IF NOT EXISTS notification_preferences (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE,
  in_app_enabled INTEGER NOT NULL DEFAULT 1,
  email_enabled INTEGER NOT NULL DEFAULT 1,
  push_enabled INTEGER NOT NULL DEFAULT 0,
  muted_types TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 8. organizations
CREATE TABLE IF NOT EXISTS organizations (
  id TEXT NOT NULL PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT NULL,
  logo_url TEXT NULL,
  website_url TEXT NULL,
  is_verified INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS ix_organizations_owner_id ON organizations (owner_id);

-- 9. communities
CREATE TABLE IF NOT EXISTS communities (
  id TEXT NOT NULL PRIMARY KEY,
  organization_id TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT NULL,
  logo_url TEXT NULL,
  is_public INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1,
  lifecycle_status TEXT NOT NULL DEFAULT 'active',
  submitted_by_id TEXT NULL,
  reviewed_by_id TEXT NULL,
  reviewed_at TEXT NULL,
  review_reason TEXT NULL,
  membership_access TEXT NOT NULL DEFAULT 'invite_only',
  deleted_at TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
  FOREIGN KEY (submitted_by_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (reviewed_by_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_communities_org_active ON communities (organization_id, is_active);
CREATE INDEX IF NOT EXISTS ix_communities_search_name ON communities (is_public, is_active, name);
CREATE INDEX IF NOT EXISTS ix_communities_submitted_by ON communities (submitted_by_id);
CREATE INDEX IF NOT EXISTS ix_communities_deleted_at ON communities (deleted_at);

-- 10. memberships
CREATE TABLE IF NOT EXISTS memberships (
  id TEXT NOT NULL PRIMARY KEY,
  community_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  status TEXT NOT NULL DEFAULT 'active',
  joined_at TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_membership_community_user UNIQUE (community_id, user_id),
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_memberships_user_status ON memberships (user_id, status);
CREATE INDEX IF NOT EXISTS ix_memberships_community_status ON memberships (community_id, status);

-- 11. venues
CREATE TABLE IF NOT EXISTS venues (
  id TEXT NOT NULL PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  city TEXT NULL,
  region TEXT NULL,
  lga TEXT NULL,
  country_code TEXT NOT NULL DEFAULT 'NG',
  latitude REAL NULL,
  longitude REAL NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_venues_city ON venues (city);

-- 12. events
CREATE TABLE IF NOT EXISTS events (
  id TEXT NOT NULL PRIMARY KEY,
  community_id TEXT NOT NULL,
  organizer_id TEXT NOT NULL,
  venue_id TEXT NULL,
  title TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  cover_image_url TEXT NULL,
  category TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  contact_email TEXT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Africa/Lagos',
  location_type TEXT NOT NULL,
  online_url TEXT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  published_at TEXT NULL,
  geofence_enabled INTEGER NOT NULL DEFAULT 0,
  geofence_radius_meters INTEGER NULL,
  geofence_max_accuracy_meters INTEGER NOT NULL DEFAULT 50,
  check_in_opens_at TEXT NULL,
  check_in_closes_at TEXT NULL,
  self_check_in_enabled INTEGER NOT NULL DEFAULT 0,
  self_checkout_enabled INTEGER NOT NULL DEFAULT 0,
  checkout_opens_at TEXT NULL,
  peer_confirmation_enabled INTEGER NOT NULL DEFAULT 0,
  confirmations_required INTEGER NOT NULL DEFAULT 0,
  organizer_verification_enabled INTEGER NOT NULL DEFAULT 1,
  qr_attendance_enabled INTEGER NOT NULL DEFAULT 1,
  peer_confirmation_deadline TEXT NULL,
  required_verification_methods TEXT NOT NULL DEFAULT '[]',
  peer_selection_limit INTEGER NOT NULL DEFAULT 5,
  peer_eligibility_statuses TEXT NOT NULL DEFAULT '[]',
  is_suspended INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
  FOREIGN KEY (organizer_id) REFERENCES users(id) ON DELETE RESTRICT,
  FOREIGN KEY (venue_id) REFERENCES venues(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_events_organizer_id ON events (organizer_id);
CREATE INDEX IF NOT EXISTS ix_events_category ON events (category);
CREATE INDEX IF NOT EXISTS ix_events_suspended ON events (is_suspended);
CREATE INDEX IF NOT EXISTS ix_events_discovery ON events (status, starts_at);
CREATE INDEX IF NOT EXISTS ix_events_discovery_ends ON events (status, ends_at);
CREATE INDEX IF NOT EXISTS ix_events_community_status ON events (community_id, status);
CREATE INDEX IF NOT EXISTS ix_events_search_title ON events (status, title);
CREATE INDEX IF NOT EXISTS ix_events_deleted_at ON events (deleted_at);

-- 13. event_staff
CREATE TABLE IF NOT EXISTS event_staff (
  id TEXT NOT NULL PRIMARY KEY,
  event_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_event_staff_event_user UNIQUE (event_id, user_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_event_staff_user_active ON event_staff (user_id, is_active);

-- 14. event_bookmarks
CREATE TABLE IF NOT EXISTS event_bookmarks (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_event_bookmark_user_event UNIQUE (user_id, event_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
);

-- 15. ticket_types
CREATE TABLE IF NOT EXISTS ticket_types (
  id TEXT NOT NULL PRIMARY KEY,
  event_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NULL,
  price REAL NOT NULL DEFAULT 0.00,
  currency TEXT NOT NULL DEFAULT 'NGN',
  quantity INTEGER NOT NULL,
  sales_start TEXT NULL,
  sales_end TEXT NULL,
  visibility TEXT NOT NULL DEFAULT 'public',
  max_per_user INTEGER NOT NULL DEFAULT 1,
  max_per_order INTEGER NOT NULL DEFAULT 4,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT ck_ticket_type_price_nonnegative CHECK (price >= 0),
  CONSTRAINT ck_ticket_type_quantity_nonnegative CHECK (quantity >= 0),
  CONSTRAINT ck_ticket_type_max_per_user_positive CHECK (max_per_user > 0),
  CONSTRAINT ck_ticket_type_max_per_order_positive CHECK (max_per_order > 0),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_ticket_types_event_sales ON ticket_types (event_id, sales_start, sales_end);

-- 16. orders
CREATE TABLE IF NOT EXISTS orders (
  id TEXT NOT NULL PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  total_amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'NGN',
  expires_at TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS ix_orders_user_status ON orders (user_id, status);
CREATE INDEX IF NOT EXISTS ix_orders_event_status ON orders (event_id, status);

-- 17. tickets
CREATE TABLE IF NOT EXISTS tickets (
  id TEXT NOT NULL PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  qr_token TEXT NOT NULL UNIQUE,
  event_id TEXT NOT NULL,
  ticket_type_id TEXT NOT NULL,
  attendee_id TEXT NOT NULL,
  purchaser_id TEXT NULL,
  order_id TEXT NULL,
  assignment_state TEXT NOT NULL DEFAULT 'claimed',
  status TEXT NOT NULL DEFAULT 'reserved',
  used_at TEXT NULL,
  validated_by_id TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE RESTRICT,
  FOREIGN KEY (ticket_type_id) REFERENCES ticket_types(id) ON DELETE RESTRICT,
  FOREIGN KEY (attendee_id) REFERENCES users(id) ON DELETE RESTRICT,
  FOREIGN KEY (purchaser_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL,
  FOREIGN KEY (validated_by_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_tickets_event_status ON tickets (event_id, status);
CREATE INDEX IF NOT EXISTS ix_tickets_attendee_status ON tickets (attendee_id, status);
CREATE INDEX IF NOT EXISTS ix_tickets_event_holder ON tickets (event_id, attendee_id, ticket_type_id);
CREATE INDEX IF NOT EXISTS ix_tickets_order_id ON tickets (order_id);
CREATE INDEX IF NOT EXISTS ix_tickets_ticket_type_id ON tickets (ticket_type_id);

-- 18. ticket_transfers
CREATE TABLE IF NOT EXISTS ticket_transfers (
  id TEXT NOT NULL PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  created_by_id TEXT NOT NULL,
  recipient_email TEXT NULL,
  recipient_user_id TEXT NULL,
  claim_token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  expires_at TEXT NOT NULL,
  claimed_at TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE RESTRICT,
  FOREIGN KEY (recipient_user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_ticket_transfers_ticket_status ON ticket_transfers (ticket_id, status);
CREATE INDEX IF NOT EXISTS ix_ticket_transfers_recipient_status ON ticket_transfers (recipient_email, status);

-- 19. entitlements
CREATE TABLE IF NOT EXISTS entitlements (
  id TEXT NOT NULL PRIMARY KEY,
  event_id TEXT NOT NULL,
  ticket_type_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1,
  redemption_mode TEXT NOT NULL DEFAULT 'either',
  redemption_starts_at TEXT NULL,
  redemption_ends_at TEXT NULL,
  requires_check_in INTEGER NOT NULL DEFAULT 1,
  requires_checkout INTEGER NOT NULL DEFAULT 0,
  min_attendance_minutes INTEGER NULL,
  requires_geofence INTEGER NOT NULL DEFAULT 0,
  requires_staff_validation INTEGER NOT NULL DEFAULT 1,
  one_time INTEGER NOT NULL DEFAULT 1,
  max_redemptions_per_ticket INTEGER NOT NULL DEFAULT 1,
  eligibility TEXT NOT NULL DEFAULT '{}',
  created_by_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT ck_entitlement_quantity_nonnegative CHECK (quantity >= 0),
  CONSTRAINT ck_entitlement_max_redemptions_positive CHECK (max_redemptions_per_ticket >= 1),
  CONSTRAINT ck_entitlement_min_attendance_nonnegative CHECK (min_attendance_minutes IS NULL OR min_attendance_minutes >= 0),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (ticket_type_id) REFERENCES ticket_types(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS ix_entitlements_type_active ON entitlements (ticket_type_id, is_active);
CREATE INDEX IF NOT EXISTS ix_entitlements_event_active ON entitlements (event_id, is_active);

-- 20. ticket_entitlements
CREATE TABLE IF NOT EXISTS ticket_entitlements (
  id TEXT NOT NULL PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  entitlement_id TEXT NOT NULL,
  quantity_total INTEGER NOT NULL DEFAULT 1,
  quantity_redeemed INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'available',
  last_redeemed_at TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_ticket_entitlement UNIQUE (ticket_id, entitlement_id),
  CONSTRAINT ck_ticket_entitlement_total_nonnegative CHECK (quantity_total >= 0),
  CONSTRAINT ck_ticket_entitlement_redeemed_nonnegative CHECK (quantity_redeemed >= 0),
  FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
  FOREIGN KEY (entitlement_id) REFERENCES entitlements(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_ticket_entitlements_ticket_status ON ticket_entitlements (ticket_id, status);
CREATE INDEX IF NOT EXISTS ix_ticket_entitlements_entitlement ON ticket_entitlements (entitlement_id);

-- 21. entitlement_redemptions
CREATE TABLE IF NOT EXISTS entitlement_redemptions (
  id TEXT NOT NULL PRIMARY KEY,
  ticket_entitlement_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  ticket_id TEXT NOT NULL,
  entitlement_id TEXT NOT NULL,
  holder_id TEXT NOT NULL,
  code_hash TEXT NOT NULL UNIQUE,
  qr_token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'issued',
  expires_at TEXT NOT NULL,
  redeemed_at TEXT NULL,
  redeemed_by_id TEXT NULL,
  redeemed_method TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (ticket_entitlement_id) REFERENCES ticket_entitlements(id) ON DELETE CASCADE,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
  FOREIGN KEY (entitlement_id) REFERENCES entitlements(id) ON DELETE CASCADE,
  FOREIGN KEY (holder_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (redeemed_by_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_entitlement_redemptions_code_status ON entitlement_redemptions (code_hash, status);
CREATE INDEX IF NOT EXISTS ix_entitlement_redemptions_event_status ON entitlement_redemptions (event_id, status);
CREATE INDEX IF NOT EXISTS ix_entitlement_redemptions_ticket_status ON entitlement_redemptions (ticket_id, status);

-- 22. payments
CREATE TABLE IF NOT EXISTS payments (
  id TEXT NOT NULL PRIMARY KEY,
  order_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_reference TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'NGN',
  verified_at TEXT NULL,
  refunded_at TEXT NULL,
  failure_reason TEXT NULL,
  provider_metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT ix_payments_provider_reference UNIQUE (provider, provider_reference),
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS ix_payments_order_status ON payments (order_id, status);

-- 23. payment_refunds
CREATE TABLE IF NOT EXISTS payment_refunds (
  id TEXT NOT NULL PRIMARY KEY,
  payment_id TEXT NOT NULL,
  requested_by_id TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  amount REAL NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'requesting',
  provider_reference TEXT NULL,
  ticket_states TEXT NOT NULL DEFAULT '{}',
  error_code TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_payment_refund_scope UNIQUE (payment_id, scope_key),
  CONSTRAINT ck_payment_refund_positive CHECK (amount > 0),
  FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE RESTRICT,
  FOREIGN KEY (requested_by_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS ix_payment_refunds_status ON payment_refunds (status);

-- 24. attendances
CREATE TABLE IF NOT EXISTS attendances (
  id TEXT NOT NULL PRIMARY KEY,
  event_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  ticket_id TEXT NULL,
  status TEXT NOT NULL DEFAULT 'not_checked_in',
  checked_in_at TEXT NULL,
  checked_out_at TEXT NULL,
  duration_seconds INTEGER NULL,
  confidence_score REAL NOT NULL DEFAULT 0.00,
  flagged_for_review INTEGER NOT NULL DEFAULT 0,
  review_reason TEXT NULL,
  review_status TEXT NOT NULL DEFAULT 'open',
  reviewed_by_id TEXT NULL,
  reviewed_at TEXT NULL,
  review_resolution TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_attendance_event_user UNIQUE (event_id, user_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE SET NULL,
  FOREIGN KEY (reviewed_by_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_attendances_event_status ON attendances (event_id, status);
CREATE INDEX IF NOT EXISTS ix_attendances_event_checkout ON attendances (event_id, checked_out_at);

-- 25. attendance_verifications
CREATE TABLE IF NOT EXISTS attendance_verifications (
  id TEXT NOT NULL PRIMARY KEY,
  attendance_id TEXT NOT NULL,
  method TEXT NOT NULL,
  is_valid INTEGER NOT NULL,
  verified_at TEXT NOT NULL,
  verifier_id TEXT NULL,
  latitude REAL NULL,
  longitude REAL NULL,
  accuracy_meters REAL NULL,
  reason TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_attendance_verification_method UNIQUE (attendance_id, method),
  FOREIGN KEY (attendance_id) REFERENCES attendances(id) ON DELETE CASCADE,
  FOREIGN KEY (verifier_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_attendance_verifications_attendance_valid ON attendance_verifications (attendance_id, is_valid);

-- 26. peer_confirmations
CREATE TABLE IF NOT EXISTS peer_confirmations (
  id TEXT NOT NULL PRIMARY KEY,
  event_id TEXT NOT NULL,
  confirmer_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  decision TEXT NOT NULL,
  suspicious INTEGER NOT NULL DEFAULT 0,
  submitted_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_peer_confirmation_pair UNIQUE (event_id, confirmer_id, subject_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (confirmer_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (subject_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_peer_confirmations_subject_decision ON peer_confirmations (subject_id, decision);

-- 27. tasks
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT NOT NULL PRIMARY KEY,
  community_id TEXT NOT NULL,
  event_id TEXT NULL,
  created_by_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  due_at TEXT NULL,
  priority TEXT NOT NULL DEFAULT 'normal',
  impact_point_reward INTEGER NOT NULL DEFAULT 0,
  reward_mode TEXT NOT NULL DEFAULT 'legacy_rule',
  verification_required INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1,
  is_suspended INTEGER NOT NULL DEFAULT 0,
  attachments TEXT NOT NULL DEFAULT '[]',
  task_type TEXT NOT NULL DEFAULT 'general',
  task_config TEXT NOT NULL DEFAULT '{}',
  required_evidence_types TEXT NOT NULL DEFAULT '["text"]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS ix_tasks_suspended ON tasks (is_suspended);
CREATE INDEX IF NOT EXISTS ix_tasks_community_due ON tasks (community_id, due_at);
CREATE INDEX IF NOT EXISTS ix_tasks_search_title ON tasks (community_id, is_active, title);

-- 28. task_assignments
CREATE TABLE IF NOT EXISTS task_assignments (
  id TEXT NOT NULL PRIMARY KEY,
  task_id TEXT NOT NULL,
  assignee_id TEXT NOT NULL,
  assigned_by_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'assigned',
  accepted_at TEXT NULL,
  completed_at TEXT NULL,
  verified_at TEXT NULL,
  verified_by_id TEXT NULL,
  rejection_reason TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_task_assignment_assignee UNIQUE (task_id, assignee_id),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  FOREIGN KEY (assignee_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (assigned_by_id) REFERENCES users(id) ON DELETE RESTRICT,
  FOREIGN KEY (verified_by_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_task_assignments_assignee_status ON task_assignments (assignee_id, status);

-- 29. task_submissions
CREATE TABLE IF NOT EXISTS task_submissions (
  id TEXT NOT NULL PRIMARY KEY,
  assignment_id TEXT NOT NULL,
  evidence_text TEXT NULL,
  evidence_url TEXT NULL,
  submitted_at TEXT NOT NULL,
  evidence_attachments TEXT NOT NULL DEFAULT '[]',
  attachment_ids TEXT NOT NULL DEFAULT '[]',
  location_evidence TEXT NOT NULL DEFAULT '{}',
  answers TEXT NOT NULL DEFAULT '{}',
  assessment_result TEXT NOT NULL DEFAULT '{}',
  idempotency_key TEXT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (assignment_id) REFERENCES task_assignments(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_task_submissions_assignment_submitted ON task_submissions (assignment_id, submitted_at);

-- 30. task_attachments
CREATE TABLE IF NOT EXISTS task_attachments (
  id TEXT NOT NULL PRIMARY KEY,
  assignment_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (assignment_id) REFERENCES task_assignments(id) ON DELETE RESTRICT,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS ix_task_attachments_assignment_id ON task_attachments (assignment_id);
CREATE INDEX IF NOT EXISTS ix_task_attachments_owner_id ON task_attachments (owner_id);

-- 31. activity_opportunities
CREATE TABLE IF NOT EXISTS activity_opportunities (
  id TEXT NOT NULL PRIMARY KEY,
  community_id TEXT NOT NULL,
  created_by_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  activity_type TEXT NOT NULL,
  dimension TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  location TEXT NULL,
  capacity INTEGER NULL,
  members_only INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft',
  is_suspended INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS ix_activity_opportunities_suspended ON activity_opportunities (is_suspended);
CREATE INDEX IF NOT EXISTS ix_activity_opportunities_discovery ON activity_opportunities (status, starts_at);
CREATE INDEX IF NOT EXISTS ix_activity_opportunities_community_status ON activity_opportunities (community_id, status);
CREATE INDEX IF NOT EXISTS ix_activity_opportunities_deleted_at ON activity_opportunities (deleted_at);

-- 32. opportunity_registrations
CREATE TABLE IF NOT EXISTS opportunity_registrations (
  id TEXT NOT NULL PRIMARY KEY,
  opportunity_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'registered',
  completed_at TEXT NULL,
  verified_at TEXT NULL,
  verified_by_id TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_opportunity_registration_participant UNIQUE (opportunity_id, participant_id),
  FOREIGN KEY (opportunity_id) REFERENCES activity_opportunities(id) ON DELETE CASCADE,
  FOREIGN KEY (participant_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (verified_by_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_opportunity_registrations_opportunity_status ON opportunity_registrations (opportunity_id, status);

-- 33. activities
CREATE TABLE IF NOT EXISTS activities (
  id TEXT NOT NULL PRIMARY KEY,
  submission_key TEXT NULL,
  community_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  event_id TEXT NULL,
  opportunity_id TEXT NULL,
  activity_type TEXT NOT NULL,
  dimension TEXT NOT NULL,
  description TEXT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  occurred_at TEXT NOT NULL,
  verified_by_id TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_activity_submission UNIQUE (user_id, submission_key),
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  FOREIGN KEY (opportunity_id) REFERENCES activity_opportunities(id) ON DELETE SET NULL,
  FOREIGN KEY (verified_by_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_activities_community_dimension ON activities (community_id, dimension);
CREATE INDEX IF NOT EXISTS ix_activities_opportunity_id ON activities (opportunity_id);

-- 34. contribution_cycles
CREATE TABLE IF NOT EXISTS contribution_cycles (
  id TEXT NOT NULL PRIMARY KEY,
  community_id TEXT NOT NULL,
  name TEXT NOT NULL,
  points_cap INTEGER NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT ck_contribution_cycle_cap CHECK (points_cap >= 0),
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS ix_contribution_cycles_community_id ON contribution_cycles (community_id);

-- 35. contributions
CREATE TABLE IF NOT EXISTS contributions (
  id TEXT NOT NULL PRIMARY KEY,
  submission_key TEXT NULL,
  cycle_id TEXT NULL,
  community_id TEXT NOT NULL,
  event_id TEXT NULL,
  contributor_id TEXT NOT NULL,
  contribution_type TEXT NOT NULL,
  amount REAL NULL,
  currency TEXT NULL,
  purpose TEXT NOT NULL,
  reference TEXT NULL,
  occurred_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  verified_by_id TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_contribution_submission UNIQUE (contributor_id, submission_key),
  FOREIGN KEY (cycle_id) REFERENCES contribution_cycles(id) ON DELETE RESTRICT,
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  FOREIGN KEY (contributor_id) REFERENCES users(id) ON DELETE RESTRICT,
  FOREIGN KEY (verified_by_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_contributions_community_status ON contributions (community_id, status);
CREATE INDEX IF NOT EXISTS ix_contributions_cycle_id ON contributions (cycle_id);
CREATE INDEX IF NOT EXISTS ix_contributions_event_id ON contributions (event_id);
CREATE INDEX IF NOT EXISTS ix_contributions_reference ON contributions (reference);

-- 36. impact_transactions
CREATE TABLE IF NOT EXISTS impact_transactions (
  id TEXT NOT NULL PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  community_id TEXT NOT NULL,
  points INTEGER NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT NULL,
  event_id TEXT NULL,
  task_id TEXT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  reversed_transaction_id TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE RESTRICT,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL,
  FOREIGN KEY (reversed_transaction_id) REFERENCES impact_transactions(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS ix_impact_user_status ON impact_transactions (user_id, status);
CREATE INDEX IF NOT EXISTS ix_impact_community_created ON impact_transactions (community_id, created_at);

-- 37. badges
CREATE TABLE IF NOT EXISTS badges (
  id TEXT NOT NULL PRIMARY KEY,
  community_id TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT NULL,
  icon_url TEXT NULL,
  category TEXT NOT NULL,
  requirements TEXT NOT NULL DEFAULT '{}',
  reward_points INTEGER NOT NULL DEFAULT 0,
  is_visible INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_badge_community_slug UNIQUE (community_id, slug),
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
);

-- 38. badge_awards
CREATE TABLE IF NOT EXISTS badge_awards (
  id TEXT NOT NULL PRIMARY KEY,
  badge_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  event_id TEXT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  awarded_at TEXT NOT NULL,
  awarded_by_id TEXT NULL,
  revoked_at TEXT NULL,
  revoke_reason TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_badge_award_user UNIQUE (badge_id, user_id),
  FOREIGN KEY (badge_id) REFERENCES badges(id) ON DELETE RESTRICT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  FOREIGN KEY (awarded_by_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_badge_awards_event_id ON badge_awards (event_id);

-- 39. milestones
CREATE TABLE IF NOT EXISTS milestones (
  id TEXT NOT NULL PRIMARY KEY,
  community_id TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT NULL,
  icon_url TEXT NULL,
  reward_points INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_milestone_community_slug UNIQUE (community_id, slug),
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
);

-- 40. milestone_requirements
CREATE TABLE IF NOT EXISTS milestone_requirements (
  id TEXT NOT NULL PRIMARY KEY,
  milestone_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  operator TEXT NOT NULL,
  threshold INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_milestone_requirement_metric UNIQUE (milestone_id, metric),
  FOREIGN KEY (milestone_id) REFERENCES milestones(id) ON DELETE CASCADE
);

-- 41. milestone_awards
CREATE TABLE IF NOT EXISTS milestone_awards (
  id TEXT NOT NULL PRIMARY KEY,
  milestone_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  awarded_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_milestone_award_user UNIQUE (milestone_id, user_id),
  FOREIGN KEY (milestone_id) REFERENCES milestones(id) ON DELETE RESTRICT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 42. ranks
CREATE TABLE IF NOT EXISTS ranks (
  id TEXT NOT NULL PRIMARY KEY,
  community_id TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT NULL,
  icon_url TEXT NULL,
  minimum_points INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_rank_community_slug UNIQUE (community_id, slug),
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
);

-- 43. rank_requirements
CREATE TABLE IF NOT EXISTS rank_requirements (
  id TEXT NOT NULL PRIMARY KEY,
  rank_id TEXT NOT NULL,
  requirement_type TEXT NOT NULL,
  reference_id TEXT NULL,
  threshold INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_rank_requirement UNIQUE (rank_id, requirement_type, reference_id),
  FOREIGN KEY (rank_id) REFERENCES ranks(id) ON DELETE CASCADE
);

-- 44. rank_progressions
CREATE TABLE IF NOT EXISTS rank_progressions (
  id TEXT NOT NULL PRIMARY KEY,
  rank_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  community_id TEXT NOT NULL,
  achieved_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_rank_progression_rank_user UNIQUE (rank_id, user_id),
  FOREIGN KEY (rank_id) REFERENCES ranks(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
);

-- 45. achievement_rules
CREATE TABLE IF NOT EXISTS achievement_rules (
  id TEXT NOT NULL PRIMARY KEY,
  community_id TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT NULL,
  condition_tree TEXT NOT NULL DEFAULT '{}',
  reward_definition TEXT NOT NULL DEFAULT '{}',
  version TEXT NOT NULL DEFAULT '1',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_achievement_rule_slug UNIQUE (community_id, slug),
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
);

-- 46. achievement_awards
CREATE TABLE IF NOT EXISTS achievement_awards (
  id TEXT NOT NULL PRIMARY KEY,
  rule_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  community_id TEXT NOT NULL,
  awarded_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_achievement_award_rule_user UNIQUE (rule_id, user_id),
  FOREIGN KEY (rule_id) REFERENCES achievement_rules(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
);

-- 47. event_categories
CREATE TABLE IF NOT EXISTS event_categories (
  id TEXT NOT NULL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 48. point_rules (partial unique global active rule via generated column)
CREATE TABLE IF NOT EXISTS point_rules (
  id TEXT NOT NULL PRIMARY KEY,
  community_id TEXT NULL,
  source_type TEXT NOT NULL,
  points INTEGER NOT NULL,
  max_awards_per_user INTEGER NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  active_global_source TEXT GENERATED ALWAYS AS (
    CASE WHEN community_id IS NULL AND is_active = 1 THEN source_type ELSE NULL END
  ) STORED,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_point_rule_community_source UNIQUE (community_id, source_type),
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_global_point_rule ON point_rules (active_global_source);

-- 49. point_ceilings
CREATE TABLE IF NOT EXISTS point_ceilings (
  id TEXT NOT NULL PRIMARY KEY,
  source_type TEXT NOT NULL UNIQUE,
  maximum_points INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT ck_point_ceiling_nonnegative CHECK (maximum_points >= 0)
);

-- 50. contribution_bands
CREATE TABLE IF NOT EXISTS contribution_bands (
  id TEXT NOT NULL PRIMARY KEY,
  community_id TEXT NULL,
  currency TEXT NOT NULL DEFAULT 'NGN',
  minimum_amount REAL NOT NULL,
  maximum_amount REAL NULL,
  points INTEGER NOT NULL,
  per_user_period_cap INTEGER NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_contribution_band UNIQUE (community_id, currency, minimum_amount),
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
);

-- 51. notification_rules
CREATE TABLE IF NOT EXISTS notification_rules (
  id TEXT NOT NULL PRIMARY KEY,
  community_id TEXT NOT NULL,
  notification_type TEXT NOT NULL,
  in_app_enabled INTEGER NOT NULL DEFAULT 1,
  email_enabled INTEGER NOT NULL DEFAULT 0,
  push_enabled INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_notification_rule_community_type UNIQUE (community_id, notification_type),
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
);

-- 52. notifications
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL,
  notification_type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  deduplication_key TEXT NULL UNIQUE,
  read_at TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_notifications_user_read ON notifications (user_id, read_at);

-- 53. audit_logs
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT NOT NULL PRIMARY KEY,
  actor_id TEXT NULL,
  community_id TEXT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  occurred_at TEXT NOT NULL,
  FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_audit_target ON audit_logs (target_type, target_id);
CREATE INDEX IF NOT EXISTS ix_audit_occurred_at ON audit_logs (occurred_at);

-- 54. leaderboards
CREATE TABLE IF NOT EXISTS leaderboards (
  id TEXT NOT NULL PRIMARY KEY,
  community_id TEXT NOT NULL,
  event_id TEXT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  metric TEXT NOT NULL,
  period TEXT NOT NULL,
  max_entries INTEGER NOT NULL DEFAULT 100,
  is_enabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT uq_leaderboard_community_slug UNIQUE (community_id, slug),
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
);

-- 55. scheduled_notifications
CREATE TABLE IF NOT EXISTS scheduled_notifications (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL,
  community_id TEXT NULL,
  notification_type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  idempotency_key TEXT NOT NULL UNIQUE,
  scheduled_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  next_attempt_at TEXT NULL,
  claimed_at TEXT NULL,
  delivered_at TEXT NULL,
  last_error TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_scheduled_notifications_due ON scheduled_notifications (status, scheduled_at);
CREATE INDEX IF NOT EXISTS ix_scheduled_notifications_tenant ON scheduled_notifications (community_id, status);

-- 56. promotions
CREATE TABLE IF NOT EXISTS promotions (
  id TEXT NOT NULL PRIMARY KEY,
  content_type TEXT NOT NULL,
  content_id TEXT NOT NULL,
  classification TEXT NOT NULL,
  surface TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 0,
  created_by_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT ck_promotion_schedule CHECK (ends_at > starts_at),
  CONSTRAINT ck_promotion_classification CHECK (classification IN ('featured', 'sponsored')),
  CONSTRAINT ck_promotion_content_type CHECK (content_type IN ('community', 'event', 'opportunity', 'task')),
  CONSTRAINT ck_promotion_surface CHECK (surface IN ('home', 'discover', 'event-detail', 'opportunities', 'communities', 'tasks')),
  FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS ix_promotions_delivery ON promotions (surface, is_active, starts_at, ends_at);

-- 57. personal_archives
CREATE TABLE IF NOT EXISTS personal_archives (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL,
  item_type TEXT NOT NULL,
  item_id TEXT NOT NULL,
  archived_at TEXT NOT NULL,
  CONSTRAINT ck_personal_archive_type CHECK (item_type IN ('notification', 'ticket', 'task', 'opportunity')),
  CONSTRAINT uq_personal_archive_owner_item UNIQUE (user_id, item_type, item_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_personal_archive_owner_type ON personal_archives (user_id, item_type);

-- 58. organiser_profiles (TECH4YOUTH Project 5 Extension)
CREATE TABLE IF NOT EXISTS organiser_profiles (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE,
  organisation_name TEXT NOT NULL,
  tagline TEXT NULL,
  bio TEXT NULL,
  website_url TEXT NULL,
  contact_email TEXT NULL,
  contact_phone TEXT NULL,
  logo_url TEXT NULL,
  banner_url TEXT NULL,
  social_links TEXT NOT NULL DEFAULT '{}',
  is_verified INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_organiser_profiles_org_name ON organiser_profiles (organisation_name);
