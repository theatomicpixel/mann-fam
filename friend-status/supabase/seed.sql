-- Optional: smoke-test data for local development.
-- These rows reference uuids that won't exist in auth.users, so the FK will fail on real projects.
-- Use only against a dev project where you've relaxed the profiles FK, or adapt to your real auth.users ids.

-- insert into profiles (user_id, display_name) values
--   ('00000000-0000-0000-0000-000000000001', 'Alice'),
--   ('00000000-0000-0000-0000-000000000002', 'Bob');

-- insert into presence (user_id, state) values
--   ('00000000-0000-0000-0000-000000000001', 'available'),
--   ('00000000-0000-0000-0000-000000000002', 'zone');

-- insert into friendships (user_id, friend_id, status) values
--   ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002', 'accepted'),
--   ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000001', 'accepted');
