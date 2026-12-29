-- Operator-only bootstrap for a fresh isolated pilot database.
-- Provision subway_receipt_runtime separately. Do not run over an existing receipt store.
BEGIN;

CREATE SCHEMA subway_alert_private;
REVOKE ALL ON SCHEMA subway_alert_private FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA subway_alert_private TO subway_receipt_runtime;

CREATE TABLE subway_alert_private.monitor_receipts (
  id uuid PRIMARY KEY,
  session_hash varchar(64) NOT NULL CHECK (session_hash ~ '^[0-9a-f]{64}$'),
  fingerprint_hash varchar(64) CHECK (fingerprint_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  state varchar(16) NOT NULL CHECK (state IN ('TRACKING', 'SAMPLE_MATCHED', 'CANCELLED', 'EXPIRED')),
  delivery_status varchar(16) NOT NULL CHECK (delivery_status IN ('NONE', 'SENDING', 'UNKNOWN', 'FCM_ACCEPTED', 'UNAVAILABLE', 'FAILED'))
);
REVOKE ALL ON TABLE subway_alert_private.monitor_receipts FROM PUBLIC, anon, authenticated, service_role, subway_receipt_runtime;
ALTER TABLE subway_alert_private.monitor_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE subway_alert_private.monitor_receipts FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE subway_alert_private.monitor_receipts TO subway_receipt_runtime;
CREATE POLICY receipt_runtime ON subway_alert_private.monitor_receipts
  FOR ALL TO subway_receipt_runtime USING (true) WITH CHECK (true);

COMMIT;
