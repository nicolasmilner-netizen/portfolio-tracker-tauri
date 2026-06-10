-- One alert per (position, alert_type): de-duplicate any existing rows, then
-- enforce uniqueness so concurrent syncs upsert instead of duplicating.
DELETE FROM alerts
WHERE id NOT IN (SELECT MIN(id) FROM alerts GROUP BY position_id, alert_type);

CREATE UNIQUE INDEX IF NOT EXISTS ux_alerts_position_type
  ON alerts (position_id, alert_type);
