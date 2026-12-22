-- =============================================================
-- 066 — Invite a supervisor, and say which line a new clerk works
--
--   staff_invites.role                 gains 'supervisor'. Until now an invite could
--                                      not make one, so an organisation could not set
--                                      up its own supervisors.
--   staff_invites.assigned_service_id  the line (a court's courtroom) a new clerk
--                                      starts on. Optional: a supervisor still moves
--                                      people between desks day to day.
--
-- Additive only; contains no organisation data; safe on production.
-- =============================================================

ALTER TABLE staff_invites
  MODIFY COLUMN role ENUM('line_staff','supervisor','manager','executive') NOT NULL,
  ADD COLUMN assigned_service_id CHAR(36) NULL AFTER role,
  ADD CONSTRAINT fk_invite_service FOREIGN KEY (assigned_service_id) REFERENCES services(id) ON DELETE SET NULL;
