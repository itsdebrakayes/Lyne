-- =============================================================
-- 064 — Lyne Station: kiosks and lobby TVs paired by a code
-- (21 December 2026)
--
-- A kiosk PC, or the small PC behind a lobby TV, runs the Lyne Station app.
-- On first start it shows a six-character code. A manager types the code into
-- Admin (Settings, Kiosks & Screens) and says what the device is: the
-- location's kiosk, or one of its lobby screens (migration 052). The device
-- then collects a token of its own, once, proving itself with a secret only it
-- holds. No staff password is ever typed on, or stored on, a machine the
-- public can touch.
--
--   pending   pairing_code shown on the device, nobody has claimed it yet;
--             expires after 15 minutes (the device then shows a new code)
--   claimed   a manager entered the code; kind, location and screen are set;
--             the device has 24 hours to collect its token
--   paired    token_hash set, pairing_code and pairing_secret_hash cleared
--   unpaired  revoked_at set by a manager: the token stops working within
--             30 seconds and the device goes back to showing a code
--
-- Only hashes are stored: the device's token and its pairing secret are
-- never kept in the database. Additive only (database/migrations/README.md).
-- =============================================================

CREATE TABLE IF NOT EXISTS stations (
  id                  CHAR(36)     NOT NULL,
  pairing_code        CHAR(6)      NULL,
  pairing_secret_hash CHAR(64)     NULL,
  pairing_expires_at  TIMESTAMP    NULL,
  token_hash          CHAR(64)     NULL,
  kind                ENUM('kiosk','screen') NULL,
  business_id         CHAR(36)     NULL,
  branch_id           CHAR(36)     NULL,
  display_id          CHAR(36)     NULL,
  name                VARCHAR(80)  NULL,
  platform            VARCHAR(40)  NULL,
  app_version         VARCHAR(20)  NULL,
  claimed_at          TIMESTAMP    NULL,
  claimed_by_staff_id CHAR(36)     NULL,
  paired_at           TIMESTAMP    NULL,
  last_seen_at        TIMESTAMP    NULL,
  revoked_at          TIMESTAMP    NULL,
  revoked_by_staff_id CHAR(36)     NULL,
  created_at          TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_stations_code (pairing_code),
  UNIQUE KEY uq_stations_secret (pairing_secret_hash),
  UNIQUE KEY uq_stations_token (token_hash),
  KEY idx_stations_branch (branch_id, revoked_at),
  KEY idx_stations_pending (claimed_at, pairing_expires_at),
  CONSTRAINT fk_stations_business FOREIGN KEY (business_id) REFERENCES businesses (id) ON DELETE CASCADE,
  CONSTRAINT fk_stations_branch   FOREIGN KEY (branch_id)   REFERENCES branches (id)   ON DELETE CASCADE,
  CONSTRAINT fk_stations_display  FOREIGN KEY (display_id)  REFERENCES lobby_displays (id) ON DELETE SET NULL,
  CONSTRAINT fk_stations_claimed  FOREIGN KEY (claimed_by_staff_id) REFERENCES staff (id) ON DELETE SET NULL,
  CONSTRAINT fk_stations_revoked  FOREIGN KEY (revoked_by_staff_id) REFERENCES staff (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- What a paired kiosk does (a check-in, a walk-in ticket) is audit-logged as
-- the device: actor_type 'station', actor_id the station's id. Appending a
-- value to the end of an ENUM is a metadata-only change in MySQL 8.
ALTER TABLE audit_logs
  MODIFY actor_type ENUM('staff','user','anonymous','system','station') NOT NULL DEFAULT 'anonymous';
