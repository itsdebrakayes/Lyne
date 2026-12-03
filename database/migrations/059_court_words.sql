-- =============================================================
-- 059 — A court's words for the courtroom model
--
-- 026 wrote the judiciary's words for the Traffic Court public days, where a
-- person queued about a MATTER at a desk run by a COURT CLERK. Since 056 a
-- court is modelled the way it actually sits: every courtroom (and the
-- Registry) is a service line with its own day's list, run by the courtroom
-- clerk named on that list. So the service word is Courtroom, and the server
-- word matches the role title the screens already use, Courtroom Clerk.
--
-- Location (Court), section (Division), visitor (Court User) and identifier
-- (Ticket Number) are unchanged: they were right.
--
-- Reference data only; no organisation data; safe on production.
-- =============================================================

UPDATE sector_profiles
   SET service_singular = 'Courtroom',
       service_plural   = 'Courtrooms',
       server_singular  = 'Courtroom Clerk',
       server_plural    = 'Courtroom Clerks'
 WHERE sector = 'judiciary';
