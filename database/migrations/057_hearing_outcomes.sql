-- =============================================================
-- 057 — What happened to the matter, and its history
--
-- At a counter a visit ends served or unfinished. In a courtroom a matter ends
-- the day in one of four ways, in the Judiciary's own terms:
--
--   disposed   — dealt with: judgment, plea and fine, dismissed, withdrawn
--   continued  — to another date because the case moves to its next stage
--                (for trial, part-heard, for sentencing). Not a failure.
--   adjourned  — to another date because it could not go ahead (attorney
--                absent, witness absent, file not ready, not reached). The
--                Judiciary counts these against date certainty.
--   stood_down — back to the waiting list until later the same day
--
-- Neither is a failed visit: the person attended and the court sat. So the
-- ticket closes as served and the outcome lives here, with the next date,
-- which is what the person most needs to leave with. When a sitting already
-- exists for that date, they are put on its list there and then.
--
-- Every appearance is a registration that was checked in, so a matter's history
-- is every registration carrying its case number. reference_key makes that one
-- indexed lookup; it is generated from reference, so seeded and older rows have
-- it too.
--
-- Additive only; contains no organisation data; safe on production.
-- =============================================================

CREATE TABLE IF NOT EXISTS hearing_outcomes (
    id                   CHAR(36)     NOT NULL,
    business_id          CHAR(36)     NOT NULL,
    ticket_id            CHAR(36)     NOT NULL,
    registration_id      CHAR(36)     NULL,
    session_id           CHAR(36)     NULL,
    reference            VARCHAR(60)  NULL,
    reference_key        VARCHAR(60)  NULL,
    outcome              ENUM('disposed','continued','adjourned','stood_down') NOT NULL,
    -- Why, from the court's own list of reasons (routes/hearings.js).
    reason               VARCHAR(40)  NULL,
    next_date            DATE         NULL,
    next_time            TIME         NULL,
    -- The sitting and registration made for the next date, when one existed.
    next_session_id      CHAR(36)     NULL,
    next_registration_id CHAR(36)     NULL,
    -- For the court's staff only. Never sent to the court user.
    note                 VARCHAR(400) NULL,
    recorded_by          CHAR(36)     NULL,
    recorded_at          TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    FOREIGN KEY (business_id) REFERENCES businesses(id)          ON DELETE CASCADE,
    FOREIGN KEY (ticket_id)   REFERENCES queue_tickets(id)       ON DELETE CASCADE,
    FOREIGN KEY (session_id)  REFERENCES scheduled_sessions(id)  ON DELETE SET NULL,
    FOREIGN KEY (recorded_by) REFERENCES staff(id)               ON DELETE SET NULL,
    INDEX idx_outcomes_matter (business_id, reference_key, recorded_at),
    INDEX idx_outcomes_ticket (ticket_id),
    INDEX idx_outcomes_day (business_id, recorded_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE session_registrations
    ADD COLUMN reference_key VARCHAR(60)
        GENERATED ALWAYS AS (UPPER(REGEXP_REPLACE(COALESCE(reference, ''), '[^A-Za-z0-9]', ''))) STORED
        AFTER reference,
    ADD INDEX idx_registrations_reference_key (reference_key);

-- What the bench should know before calling the list.
--   list_flags     from the court's file: restricted (name nobody), minor, in_custody
--   priority_flags set by court staff: aged_70_plus, minor, custody_plea
-- Practice Direction 4 of 2021 puts litigants aged 70 and over, and cases
-- involving minors, first; a defendant in custody who will plead is taken
-- whatever the date (PD 18 of 2021). Kept apart so a re-sent file never wipes
-- what staff marked.
ALTER TABLE session_cause_list
    ADD COLUMN list_flags     VARCHAR(120) NULL,
    ADD COLUMN priority_flags VARCHAR(120) NULL;

-- The registration an adjournment created points back at the hearing that made
-- it, so the history reads as one chain.
ALTER TABLE session_registrations
    ADD COLUMN adjourned_from_ticket_id CHAR(36) NULL AFTER queue_ticket_id;
