-- =============================================================
-- 067 — Put an adjourned matter's people on its next list
--
--   hearing_outcomes.next_match   a one-way fingerprint of the court and case
--                                 number, kept only while a matter that was
--                                 adjourned or continued is still waiting to
--                                 appear on a later list. The case number itself is
--                                 erased days after the hearing (retention.js), and
--                                 the next list usually arrives long after that.
--                                 Cleared as soon as it is matched, or once the
--                                 next date is well past.
--
-- Additive only; contains no organisation data; safe on production.
-- =============================================================

ALTER TABLE hearing_outcomes
  ADD COLUMN next_match CHAR(64) NULL AFTER next_registration_id,
  ADD INDEX idx_outcomes_next_match (next_match);
