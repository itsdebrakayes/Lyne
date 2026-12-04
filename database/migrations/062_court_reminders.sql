-- =============================================================
-- 062 — The day-before reminder for a court date
--
-- The afternoon before a sitting, everyone on its list Lyne can reach is
-- reminded (utils/courtReminders.js). reminded_at records that it was done,
-- so a registration is reminded once however often the job runs.
--
-- Additive only; contains no organisation data; safe on production.
-- =============================================================

ALTER TABLE session_registrations ADD COLUMN reminded_at DATETIME NULL;
