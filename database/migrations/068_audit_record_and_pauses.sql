-- =============================================================
-- 068 — A long audit record, and a pause on erasing
-- (22 December 2026)
--
--   businesses.audit_years   how many years this organisation's audit record is
--                            kept: which member of staff did what, and when, with
--                            no customer in it. 7 covers the six years tax records
--                            and most claims need, and the year in progress. The
--                            organisation chooses; jobs/retention.js enforces it.
--
--   erasure_pauses           an organisation facing a complaint, an investigation
--                            or a court case stops Lyne erasing what it holds about
--                            some days, at one location or at all of them
--                            (lib/erasurePauses.js). branch_id NULL is every
--                            location; to_date NULL is "and every day after".
--                            Nothing in the range is erased until lifted_at is set.
--
--   forget_asked_at          on the three records that name a visitor: the person
--                            deleted their account while a pause covered the visit.
--                            It is cleared of them the night after the pause ends.
--
-- Additive only; contains no organisation data; safe on production.
-- =============================================================

ALTER TABLE businesses
  ADD COLUMN audit_years TINYINT UNSIGNED NOT NULL DEFAULT 7;

CREATE TABLE IF NOT EXISTS erasure_pauses (
  id          CHAR(36)     NOT NULL,
  business_id CHAR(36)     NOT NULL,
  branch_id   CHAR(36)     NULL,
  from_date   DATE         NOT NULL,
  to_date     DATE         NULL,
  reason      VARCHAR(255) NOT NULL,
  placed_by   CHAR(36)     NULL,
  placed_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  lifted_by   CHAR(36)     NULL,
  lifted_at   TIMESTAMP    NULL,
  PRIMARY KEY (id),
  KEY idx_pauses_open (business_id, lifted_at),
  CONSTRAINT fk_pauses_business FOREIGN KEY (business_id) REFERENCES businesses (id) ON DELETE CASCADE,
  CONSTRAINT fk_pauses_branch   FOREIGN KEY (branch_id)   REFERENCES branches (id)   ON DELETE CASCADE,
  CONSTRAINT fk_pauses_placed   FOREIGN KEY (placed_by)   REFERENCES staff (id)      ON DELETE SET NULL,
  CONSTRAINT fk_pauses_lifted   FOREIGN KEY (lifted_by)   REFERENCES staff (id)      ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE queue_tickets
  ADD COLUMN forget_asked_at TIMESTAMP NULL,
  ADD INDEX idx_tickets_forget_asked (forget_asked_at);
ALTER TABLE session_registrations
  ADD COLUMN forget_asked_at TIMESTAMP NULL,
  ADD INDEX idx_registrations_forget_asked (forget_asked_at);
ALTER TABLE ticket_ratings
  ADD COLUMN forget_asked_at TIMESTAMP NULL,
  ADD INDEX idx_ratings_forget_asked (forget_asked_at);
