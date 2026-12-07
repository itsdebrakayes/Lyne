-- =============================================================
-- 063 — A lobby screen may show and say the name it is calling
-- (5 December 2026)
--
-- Until now a "Now Serving" screen (migration 052) showed ticket numbers and
-- counters only. A court calls people by name, and so do many clinics, so a
-- manager can now choose, screen by screen, what the screen shows with each
-- number and how often it says each call:
--
--   names      'off'    the number only (the default, and every existing screen)
--              'short'  first name and the initial of the last ("Marcus H.")
--              'full'   the whole name as it was given
--   say_times  0        a chime only
--              1 to 3   the call is said that many times: the number, the name
--                       the screen shows (if any) and where to go (default 2)
--
-- A restricted matter or a minor on a court list is never named, whatever
-- the setting (src/lib/lobbyDisplay.js). Each change is audit-logged with
-- its value: lobby_display_names_<off|short|full>, lobby_display_say_times_<n>.
--
-- Two screens at one location that can show the same call never both speak,
-- or they would talk over each other across the hall (routes/display.js keeps
-- it so). Of any such pair already set up, the older keeps its voice.
--
-- A screen says calls one at a time, in the order they were made. Two desks
-- can call in the same second, so a call's time is kept to the millisecond.
--
-- Additive only; contains no organisation data; safe on production.
-- =============================================================

ALTER TABLE lobby_displays
  ADD COLUMN names ENUM('off', 'short', 'full') NOT NULL DEFAULT 'off' AFTER service_id,
  ADD COLUMN say_times TINYINT UNSIGNED NOT NULL DEFAULT 2 AFTER names;

UPDATE lobby_displays d
  JOIN lobby_displays o
    ON o.branch_id = d.branch_id AND o.id <> d.id AND o.revoked_at IS NULL
   AND (o.created_at < d.created_at OR (o.created_at = d.created_at AND o.id < d.id))
   AND (o.service_id IS NULL OR d.service_id IS NULL OR o.service_id = d.service_id)
   SET d.say_times = 0
 WHERE d.revoked_at IS NULL;

ALTER TABLE queue_events
  MODIFY event_timestamp TIMESTAMP(3) NULL DEFAULT CURRENT_TIMESTAMP(3);
