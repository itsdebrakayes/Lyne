-- =============================================================
-- 061 — An outcome for a matter nobody checked in for
--
-- When a listed matter is called and nobody answers, the court adjourns it
-- and, in a traffic court, usually issues a warrant. The person never checked
-- in, so there is no ticket. The outcome still belongs in the court's record
-- and its statistics, so hearing_outcomes.ticket_id may now be empty; the
-- sitting, the reference and the reason say which matter it was.
--
-- Additive only; contains no organisation data; safe on production.
-- =============================================================

ALTER TABLE hearing_outcomes MODIFY ticket_id CHAR(36) NULL;
