-- =============================================================
-- 056 — The list feed: the court's own export, sent to us on a schedule
--
-- 029 let staff paste or upload a day's list by hand. A court lists hundreds of
-- matters a week across many courtrooms, and its case system can export the
-- list but has no API. So the list now arrives by itself: a small connector on
-- a registry computer picks up the export (a CSV, or the printed "List of
-- Sittings" PDF), encrypts it (AES-256-GCM, a key only that computer and this
-- server hold), and posts it here. A registrar can also drop the PDF in by hand.
-- Each sitting in the file becomes a session with its cause list loaded; a
-- corrected file sent later updates the same sittings instead of creating new
-- ones. Imported sittings wait as drafts until a person has checked them
-- against the court's own list.
--
-- Rules the code holds (apps/backend/src/routes/listFeed.js):
--   * The file is never stored. Only the fields a sitting needs are kept.
--   * The same file twice is one import (content_sha256).
--   * A sitting is found again by external_ref, so a re-sent week updates it.
--
-- Additive only; contains no organisation data; safe on production.
-- =============================================================

-- One per computer allowed to send lists. The secret is shown once, when the
-- key is made, and stored sealed (FIELD_ENCRYPTION_KEY). Revoking is final.
CREATE TABLE IF NOT EXISTS list_feed_keys (
    id                CHAR(36)     NOT NULL,
    business_id       CHAR(36)     NOT NULL,
    label             VARCHAR(120) NOT NULL,
    secret_sealed     VARCHAR(512) NOT NULL,
    -- New sittings arrive as drafts for the registry to review, unless the
    -- organisation chose to publish them as they land.
    publish_on_import TINYINT(1)   NOT NULL DEFAULT 0,
    created_by        CHAR(36)     NULL,
    created_at        TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
    last_used_at      DATETIME     NULL,
    revoked_at        DATETIME     NULL,
    revoked_by        CHAR(36)     NULL,
    PRIMARY KEY (id),
    FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by)  REFERENCES staff(id)      ON DELETE SET NULL,
    FOREIGN KEY (revoked_by)  REFERENCES staff(id)      ON DELETE SET NULL,
    INDEX idx_list_feed_keys_business (business_id, revoked_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every file received, applied or refused, so the registry can see what came
-- in and what needs fixing at their end.
CREATE TABLE IF NOT EXISTS list_feed_imports (
    id                CHAR(36)     NOT NULL,
    business_id       CHAR(36)     NOT NULL,
    key_id            CHAR(36)     NULL,
    file_name         VARCHAR(200) NULL,
    content_sha256    CHAR(64)     NOT NULL,
    received_at       TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
    status            ENUM('applied','rejected') NOT NULL,
    rows_read         INT          NOT NULL DEFAULT 0,
    rows_loaded       INT          NOT NULL DEFAULT 0,
    sittings_created  INT          NOT NULL DEFAULT 0,
    sittings_updated  INT          NOT NULL DEFAULT 0,
    first_date        DATE         NULL,
    last_date         DATE         NULL,
    -- Rows we could not use, each with the row number and why: [{row, reference, reason}].
    problems          JSON         NULL,
    error             VARCHAR(255) NULL,
    -- 'csv' or 'list_of_sittings' (the printed list, PDF or text).
    format            VARCHAR(20)  NULL,
    -- Set when a registrar uploaded the file by hand instead of the connector.
    uploaded_by       CHAR(36)     NULL,
    PRIMARY KEY (id),
    FOREIGN KEY (business_id) REFERENCES businesses(id)     ON DELETE CASCADE,
    FOREIGN KEY (key_id)      REFERENCES list_feed_keys(id) ON DELETE SET NULL,
    FOREIGN KEY (uploaded_by) REFERENCES staff(id)          ON DELETE SET NULL,
    INDEX idx_list_feed_imports_business (business_id, received_at),
    INDEX idx_list_feed_imports_hash (business_id, content_sha256)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The sitting's identity in the court's world (court, date, courtroom), so a
-- re-sent file finds the session it made last time.
--
-- hearing_mode: in person, by video conference, or hybrid, as the list says.
-- meeting_url: the video link. It lets anyone into a hearing, so it is sealed
-- and is only ever shown to staff and to the people listed in that sitting.
-- checked_at/by: a registrar compared this sitting with the court's own list.
ALTER TABLE scheduled_sessions
    ADD COLUMN external_ref   VARCHAR(160) NULL AFTER queue_id,
    ADD COLUMN hearing_mode   ENUM('in_person','remote','hybrid') NOT NULL DEFAULT 'in_person' AFTER venue_address,
    ADD COLUMN meeting_url    VARCHAR(1024) NULL AFTER hearing_mode,
    ADD COLUMN checked_at     DATETIME     NULL,
    ADD COLUMN checked_by     CHAR(36)     NULL,
    ADD COLUMN presiding      VARCHAR(160) NULL AFTER description,
    ADD COLUMN feed_import_id CHAR(36)     NULL AFTER external_ref,
    ADD UNIQUE KEY uq_sessions_external_ref (business_id, external_ref);

-- What the matter is listed for (Mention, Trial, Plea) and its title as the
-- list prints it (R v Brown). The title names people, so it is stored sealed.
ALTER TABLE session_cause_list
    ADD COLUMN hearing_type VARCHAR(60)  NULL AFTER division,
    ADD COLUMN matter_title VARCHAR(512) NULL AFTER hearing_type;
