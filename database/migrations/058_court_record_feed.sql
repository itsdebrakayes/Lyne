-- =============================================================
-- 058 — The court record goes home
--
-- The court's own case system is the record of what happened to a matter.
-- Lyne holds what the courtroom clerk recorded until that system confirms it
-- has it, and for as many days after the hearing as the court chooses, so
-- there is time to see it handed over and the clerk's History still reads.
-- After that the retention sweep erases the case number
-- and the clerk's note, and the court's list for that sitting, and keeps only
-- counts: a matter in Court 9 was adjourned that day, for want of a witness.
--
-- The connector on the court's network collects outcomes and says which ones
-- the court's system took (routes/courtRecord.js). Nothing is erased before
-- that: if the court's system is down for a week, the week waits here.
--
--   delivered_at  when the court's system confirmed it took the outcome
--   delivery_ref  that system's own reference for it, when it gives one
--   erased_at     when the case details were erased here
--
-- court_record_settings.keep_days is how many days after the hearing its case
-- details stay here: 0 to 30, set by the Court Administration Division. A
-- court without a row uses the default in routes/courtRecord.js (6: a matter
-- heard on a Friday is erased early on the next Thursday).
--
-- Additive only; contains no organisation data; safe on production.
-- =============================================================

ALTER TABLE hearing_outcomes
    ADD COLUMN delivered_at TIMESTAMP   NULL AFTER recorded_at,
    ADD COLUMN delivery_ref VARCHAR(80) NULL AFTER delivered_at,
    ADD COLUMN erased_at    TIMESTAMP   NULL AFTER delivery_ref,
    ADD INDEX idx_outcomes_waiting (business_id, delivered_at);

CREATE TABLE IF NOT EXISTS court_record_settings (
    business_id CHAR(36)         NOT NULL,
    keep_days   TINYINT UNSIGNED NOT NULL,
    updated_by  CHAR(36)         NULL,
    updated_at  TIMESTAMP        DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (business_id),
    FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
    FOREIGN KEY (updated_by)  REFERENCES staff(id)      ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
