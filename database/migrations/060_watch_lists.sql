-- =============================================================
-- 060 — Watch lists of matters
--
-- A court officer keeps a named list of matters that keep coming back
-- (adjourned again and again, a court user who does not attend) and names the
-- person who watches it. That person hears, on the staff bell, when a matter on
-- the list is dealt with, and on each sitting day a morning note of which of
-- the list's matters are on that day's lists (utils/watchAlerts.js).
--
-- A list holds only case numbers, and only for as long as Lyne holds that
-- matter anywhere else: when the court-record retention erases a matter's last
-- outcome and list entry, it leaves every watch list too (jobs/retention.js).
--
-- Additive only. Both tables have primary keys (sql_require_primary_key).
-- =============================================================

CREATE TABLE IF NOT EXISTS watch_lists (
  id             CHAR(36)      NOT NULL,
  business_id    CHAR(36)      NOT NULL,
  branch_id      CHAR(36)      NULL,
  name           VARCHAR(120)  NOT NULL,
  purpose        VARCHAR(400)  NULL,
  tags           VARCHAR(200)  NULL,
  watcher_id     CHAR(36)      NULL,
  -- The morning note on sitting days. The outcome alerts are always on.
  morning_note   TINYINT(1)    NOT NULL DEFAULT 1,
  last_note_on   DATE          NULL,
  created_by     CHAR(36)      NULL,
  created_at     TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_watch_lists_business (business_id),
  KEY idx_watch_lists_watcher (watcher_id),
  CONSTRAINT fk_watch_lists_business FOREIGN KEY (business_id) REFERENCES businesses (id) ON DELETE CASCADE,
  CONSTRAINT fk_watch_lists_watcher  FOREIGN KEY (watcher_id)  REFERENCES staff (id)      ON DELETE SET NULL,
  CONSTRAINT fk_watch_lists_creator  FOREIGN KEY (created_by)  REFERENCES staff (id)      ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS watch_list_matters (
  watch_list_id  CHAR(36)      NOT NULL,
  reference_key  VARCHAR(60)   NOT NULL,
  reference      VARCHAR(60)   NULL,
  added_by       CHAR(36)      NULL,
  added_at       TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (watch_list_id, reference_key),
  KEY idx_watch_matter (reference_key),
  CONSTRAINT fk_watch_matter_list FOREIGN KEY (watch_list_id) REFERENCES watch_lists (id) ON DELETE CASCADE,
  CONSTRAINT fk_watch_matter_by   FOREIGN KEY (added_by)      REFERENCES staff (id)       ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
