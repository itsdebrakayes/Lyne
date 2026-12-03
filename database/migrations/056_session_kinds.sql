-- =============================================================
-- 056 — Four kinds of session
--
-- 027 built one kind of session: a capped day people sign up for in advance.
-- Organisations run special days in four different ways, and each needs a
-- different set-up and a different promise to the public:
--
--   places            people say they are coming, and get a place in the
--                     order on the day (027, unchanged and still the default)
--   own_appointments  the organisation already booked each person a time and
--                     loads that list; people check in when they arrive (042)
--   appointments      people pick a free time in the app; Lyne makes the times
--                     from the hours, slot_minutes and per_slot
--   extra_hours       the branch opens outside its normal hours; nobody signs
--                     up, the chosen lines simply open and the app says so
--
-- The rules for each are in apps/backend/src/utils/sessionKinds.js.
--
-- Additive only: every existing session reads as `places`, exactly as before.
-- Contains no organisation data; safe on production.
-- =============================================================

ALTER TABLE scheduled_sessions
  ADD COLUMN kind ENUM('places', 'own_appointments', 'appointments', 'extra_hours')
      NOT NULL DEFAULT 'places' AFTER business_id,
  -- extra_hours only: every service the branch offers, including ones added later.
  ADD COLUMN all_services  TINYINT(1)        NOT NULL DEFAULT 0 AFTER service_id,
  -- appointments only: how long each appointment takes, and how many people
  -- are seen at each time (usually the number of windows serving it).
  ADD COLUMN slot_minutes  SMALLINT UNSIGNED NULL AFTER capacity,
  ADD COLUMN per_slot      SMALLINT UNSIGNED NULL AFTER slot_minutes,
  -- extra_hours only: the first day the app shows the notice. NULL = as soon
  -- as it is published.
  ADD COLUMN announce_from DATE              NULL AFTER registration_closes_at;

-- extra_hours may cover several services; every other kind keeps its one
-- service in scheduled_sessions.service_id.
CREATE TABLE IF NOT EXISTS scheduled_session_services (
    session_id  CHAR(36) NOT NULL,
    service_id  CHAR(36) NOT NULL,
    PRIMARY KEY (session_id, service_id),
    KEY idx_sss_service (service_id),
    CONSTRAINT fk_sss_session FOREIGN KEY (session_id) REFERENCES scheduled_sessions (id) ON DELETE CASCADE,
    CONSTRAINT fk_sss_service FOREIGN KEY (service_id) REFERENCES services (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
