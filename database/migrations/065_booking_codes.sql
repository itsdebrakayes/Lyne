-- =============================================================
-- 065 — The check-in code is sent to the person who booked
--
-- A booking's code goes by text to someone who agreed to texts, otherwise by
-- email (utils/bookingCode.js).
--
--   session_registrations.sms_stop_code  the "stop texts" link in that text. The
--                                        person has no ticket yet, and until now
--                                        only a ticket carried one.
--   email_log                            what sms_log is for texts: enough to limit
--                                        how often one address is written to, as a
--                                        hash, never the address.
--
-- Additive only; contains no organisation data; safe on production.
-- =============================================================

ALTER TABLE session_registrations
  ADD COLUMN sms_stop_code CHAR(8) NULL,
  ADD UNIQUE KEY uk_registration_stop_code (sms_stop_code);

CREATE TABLE IF NOT EXISTS email_log (
  id           CHAR(36)     NOT NULL,
  address_hash CHAR(64)     NOT NULL,
  purpose      VARCHAR(30)  NOT NULL,
  status       VARCHAR(20)  NOT NULL,
  provider_id  VARCHAR(64)  NULL,
  detail       VARCHAR(255) NULL,
  created_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_email_address (address_hash, created_at),
  KEY idx_email_day (created_at, status)
);
