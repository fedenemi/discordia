-- DIS-273 only: run with the owning database admin in the disposable project.
-- UUID variables come from fixtures.json, never a service credential. ON_ERROR_STOP
-- preserves fixture failures. No normal activity/read/publication is manufactured.
\set ON_ERROR_STOP on
SELECT :'mode' = 'partial_on' AS partial_on,
       :'mode' = 'partial_off' AS partial_off,
       :'mode' = 'permission_off' AS permission_off,
       :'mode' = 'permission_on' AS permission_on,
       :'mode' = 'membership_remove' AS membership_remove,
       :'mode' = 'snapshot_lock' AS snapshot_lock,
       :'mode' = 'snapshot_release' AS snapshot_release,
       :'mode' = 'snapshot_waiting' AS snapshot_waiting,
       :'mode' = 'snapshot_commit_release' AS snapshot_commit_release,
       :'mode' = 'partial_commit_release' AS partial_commit_release,
       :'mode' = 'partial_lock' AS partial_lock,
       :'mode' = 'partial_release' AS partial_release,
       :'mode' = 'activity_committed' AS activity_committed,
       :'mode' = 'pending_committed' AS pending_committed,
       :'mode' = 'earlier_read_committed' AS earlier_read_committed
\gset

\if :partial_on
-- Keep the later scope in the active traversal, but make its incarnation ambiguous.
-- Simply deactivating it would skip it and would not exercise partial failure.
BEGIN;
INSERT INTO membership_read_scopes
  (membership_id, server_id, user_id, access_version, is_active, changed_at)
SELECT :'fault_membership_id'::uuid, server_id, user_id, access_version, true, now()
FROM membership_read_scopes
WHERE membership_id = :'membership_id'::uuid AND is_active;
COMMIT;
\endif
\if :partial_off
DELETE FROM membership_read_scopes WHERE membership_id = :'fault_membership_id'::uuid;
\endif
\if :partial_lock
-- Lock only the later scope; traversal and the earlier batch still execute. The
-- probe writes a later message while mark-all waits here, then releases for 503.
SET application_name = 'dis273_partial_lock';
SET statement_timeout = '3500ms';
BEGIN;
SELECT membership_id FROM membership_read_scopes
WHERE membership_id = :'membership_id'::uuid FOR UPDATE;
SELECT pg_sleep(3);
ROLLBACK;
\endif
\if :partial_release
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
WHERE application_name = 'dis273_partial_lock' AND pid <> pg_backend_pid();
\endif

\if :permission_off
-- Servers currently has role grants, not per-channel overrides. Remove only the
-- task server's default view grant. The owner still writes through the public API.
DELETE FROM role_permissions
WHERE role_id = :'role_id'::uuid AND permission = 'view_channels';
\endif
\if :permission_on
INSERT INTO role_permissions (role_id, permission)
VALUES (:'role_id'::uuid, 'view_channels') ON CONFLICT DO NOTHING;
\endif
\if :membership_remove
-- There is no public leave/kick operation. This proves current access rechecks,
-- not production of a departure event. Rejoin uses the real invitation API.
DELETE FROM memberships
WHERE id = :'membership_id'::uuid AND user_id = :'user_id'::uuid
  AND server_id = :'server_id'::uuid;
\endif

\if :snapshot_lock
-- Hold only reads, so a real channel-activity transaction can commit while the
-- repeatable-read snapshot is blocked. Launcher releases this backend promptly
-- after observing the wait and the activity commit; the GET deadline stays 4s.
SET application_name = 'dis273_snapshot_lock';
SET statement_timeout = '3500ms';
BEGIN;
LOCK TABLE channel_reads IN ACCESS EXCLUSIVE MODE;
SELECT pg_sleep(3);
ROLLBACK;
\endif
\if :snapshot_release
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
WHERE application_name = 'dis273_snapshot_lock' AND pid <> pg_backend_pid();
\endif
\if :snapshot_waiting
SELECT EXISTS (
  SELECT 1 FROM pg_stat_activity
  WHERE wait_event_type = 'Lock' AND query LIKE '%LEFT JOIN channel_reads%'
    AND application_name <> 'dis273_snapshot_lock'
) AS snapshot_waiting;
\endif

\if :activity_committed
-- An observed committed high-water is a barrier, never the original commit time.
SELECT COALESCE((SELECT latest_message_sequence >= :'sequence'::bigint
  FROM channel_activity WHERE channel_id = :'channel_id'::uuid
    AND server_id = :'server_id'::uuid AND NOT is_deleted), false) AS committed;
\endif

\if :snapshot_commit_release
-- Witness the real committed high-water while the snapshot query still waits.
-- Release only this run's lock in the same controller exchange, so confirmation
-- transport does not consume the API's database socket timeout.
SELECT COALESCE((SELECT latest_message_sequence >= :'sequence'::bigint
  FROM channel_activity WHERE channel_id = :'channel_id'::uuid
    AND server_id = :'server_id'::uuid AND NOT is_deleted), false)
  AND EXISTS (SELECT 1 FROM pg_stat_activity
    WHERE wait_event_type = 'Lock' AND query LIKE '%LEFT JOIN channel_reads%'
      AND application_name <> 'dis273_snapshot_lock') AS commit_while_waiting
\gset
\if :commit_while_waiting
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
WHERE application_name = 'dis273_snapshot_lock' AND pid <> pg_backend_pid();
\else
SELECT false;
\endif
\endif
\if :pending_committed
SELECT EXISTS (SELECT 1 FROM unread_publication_outbox
  WHERE change = 'channel_activity' AND channel_id = :'channel_id'::uuid
    AND server_id = :'server_id'::uuid AND pending_since IS NOT NULL
    AND scope_revision > published_revision) AS pending;
\endif

\if :partial_commit_release
-- The first scope's later arrival must commit while mark-all still waits on
-- ACTIVE_SCOPE_LOCK_SQL for the deliberately ambiguous second scope.
SELECT COALESCE((SELECT latest_message_sequence >= :'sequence'::bigint
  FROM channel_activity WHERE channel_id = :'channel_id'::uuid
    AND server_id = :'server_id'::uuid AND NOT is_deleted), false)
  AND EXISTS (SELECT 1 FROM pg_stat_activity
    WHERE wait_event_type = 'Lock'
      AND query LIKE '%ORDER BY access_version DESC, membership_id%'
      AND application_name <> 'dis273_partial_lock') AS commit_while_waiting
\gset
\if :commit_while_waiting
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
WHERE application_name = 'dis273_partial_lock' AND pid <> pg_backend_pid();
\else
SELECT false;
\endif
\endif
\if :earlier_read_committed
SELECT COALESCE((SELECT read_sequence = :'sequence'::bigint
  FROM channel_reads WHERE membership_id = :'membership_id'::uuid
    AND channel_id = :'channel_id'::uuid), false) AS committed;
\endif
