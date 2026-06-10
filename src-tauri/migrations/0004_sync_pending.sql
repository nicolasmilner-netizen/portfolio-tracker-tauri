-- M7 hardening — durable "needs cloud push" set.
-- Write-through to Supabase is best-effort; on a network blip or RLS rejection a
-- locally-created position/transaction may never reach the cloud. Without this,
-- the next pullAll() (which deletes local rows absent from the cloud) would
-- permanently delete that never-synced data. Rows listed here are protected from
-- stale-deletion and retried on the next sync. Cleared once the push succeeds.
CREATE TABLE sync_pending (
  table_name  TEXT NOT NULL,   -- 'positions' | 'transactions'
  row_id      TEXT NOT NULL,
  PRIMARY KEY (table_name, row_id)
);
