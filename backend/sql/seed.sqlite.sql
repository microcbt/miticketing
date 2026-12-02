-- MiTicketing SQLite 3.x Idempotent Business Configuration Seed

-- Event categories
INSERT INTO event_categories (id, slug, name, description, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000101', 'technology', 'Technology', NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM event_categories WHERE slug = 'technology');

INSERT INTO event_categories (id, slug, name, description, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000102', 'education', 'Education', NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM event_categories WHERE slug = 'education');

INSERT INTO event_categories (id, slug, name, description, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000103', 'business', 'Business', NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM event_categories WHERE slug = 'business');

INSERT INTO event_categories (id, slug, name, description, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000104', 'community', 'Community', NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM event_categories WHERE slug = 'community');

INSERT INTO event_categories (id, slug, name, description, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000105', 'agriculture', 'Agriculture', NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM event_categories WHERE slug = 'agriculture');

INSERT INTO event_categories (id, slug, name, description, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000106', 'entertainment', 'Entertainment', NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM event_categories WHERE slug = 'entertainment');

INSERT INTO event_categories (id, slug, name, description, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000107', 'sports', 'Sports', NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM event_categories WHERE slug = 'sports');

INSERT INTO event_categories (id, slug, name, description, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000108', 'training', 'Training', NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM event_categories WHERE slug = 'training');

INSERT INTO event_categories (id, slug, name, description, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000109', 'conference', 'Conference', NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM event_categories WHERE slug = 'conference');

INSERT INTO event_categories (id, slug, name, description, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000110', 'workshop', 'Workshop', NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM event_categories WHERE slug = 'workshop');

INSERT INTO event_categories (id, slug, name, description, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000111', 'networking', 'Networking', NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM event_categories WHERE slug = 'networking');

INSERT INTO event_categories (id, slug, name, description, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000112', 'volunteer', 'Volunteer', NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM event_categories WHERE slug = 'volunteer');

INSERT INTO event_categories (id, slug, name, description, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000113', 'fundraising', 'Fundraising', NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM event_categories WHERE slug = 'fundraising');

-- Global default point rules
INSERT INTO point_rules (id, community_id, source_type, points, max_awards_per_user, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000201', NULL, 'attendance', 10, NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM point_rules WHERE community_id IS NULL AND source_type = 'attendance');

INSERT INTO point_rules (id, community_id, source_type, points, max_awards_per_user, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000202', NULL, 'task_completion', 20, NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM point_rules WHERE community_id IS NULL AND source_type = 'task_completion');

INSERT INTO point_rules (id, community_id, source_type, points, max_awards_per_user, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000203', NULL, 'volunteer_activity', 15, NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM point_rules WHERE community_id IS NULL AND source_type = 'volunteer_activity');

INSERT INTO point_rules (id, community_id, source_type, points, max_awards_per_user, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000204', NULL, 'peer_verification', 2, NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM point_rules WHERE community_id IS NULL AND source_type = 'peer_verification');

INSERT INTO point_rules (id, community_id, source_type, points, max_awards_per_user, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000205', NULL, 'leadership_activity', 30, NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM point_rules WHERE community_id IS NULL AND source_type = 'leadership_activity');

-- Global default NGN contribution bands
INSERT INTO contribution_bands (id, community_id, currency, minimum_amount, maximum_amount, points, per_user_period_cap, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000301', NULL, 'NGN', 1.00, 999.99, 2, NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM contribution_bands WHERE community_id IS NULL AND currency = 'NGN' AND minimum_amount = 1.00);

INSERT INTO contribution_bands (id, community_id, currency, minimum_amount, maximum_amount, points, per_user_period_cap, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000302', NULL, 'NGN', 1000.00, 4999.99, 5, NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM contribution_bands WHERE community_id IS NULL AND currency = 'NGN' AND minimum_amount = 1000.00);

INSERT INTO contribution_bands (id, community_id, currency, minimum_amount, maximum_amount, points, per_user_period_cap, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000303', NULL, 'NGN', 5000.00, 9999.99, 10, NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM contribution_bands WHERE community_id IS NULL AND currency = 'NGN' AND minimum_amount = 5000.00);

INSERT INTO contribution_bands (id, community_id, currency, minimum_amount, maximum_amount, points, per_user_period_cap, is_active, created_at, updated_at)
SELECT '00000000-0000-4000-8000-000000000304', NULL, 'NGN', 10000.00, NULL, 15, NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM contribution_bands WHERE community_id IS NULL AND currency = 'NGN' AND minimum_amount = 10000.00);
