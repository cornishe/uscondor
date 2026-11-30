-- Condor D1 schema, formula version 1.
-- Append-only by design (SPEC §6, §7): tables holding recorded source values
-- and Condor values reject UPDATE and DELETE at the database level.

-- Every request made to BLS or FRED, successful or not. The raw body lives in R2.
CREATE TABLE source_pulls (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  source       TEXT    NOT NULL CHECK (source IN ('BLS', 'FRED', 'MANUAL', 'BACKFILL')),
  request      TEXT    NOT NULL,          -- description of the request, never containing a key
  fetched_at   TEXT    NOT NULL,          -- ISO 8601 UTC
  http_status  INTEGER,                   -- NULL if the request never completed
  sha256       TEXT,                      -- hash of the raw body
  r2_key       TEXT,                      -- where the raw body is stored
  ok           INTEGER NOT NULL CHECK (ok IN (0, 1)),
  error        TEXT
);

-- Each CPI reference month recorded exactly once, from its first retrieval (SPEC §6).
CREATE TABLE cpi_observations (
  ref_month     TEXT PRIMARY KEY CHECK (ref_month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
  value         REAL NOT NULL CHECK (value > 0),
  release_date  TEXT,                     -- BLS publication date (New York); NULL for backfilled history
  pull_id       INTEGER NOT NULL REFERENCES source_pulls(id),
  recorded_at   TEXT NOT NULL
);

-- Later retrievals that disagree with a recorded value. Logged and disclosed, never applied.
CREATE TABLE cpi_revisions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ref_month     TEXT NOT NULL REFERENCES cpi_observations(ref_month),
  old_value     REAL NOT NULL,
  new_value     REAL NOT NULL,
  pull_id       INTEGER NOT NULL REFERENCES source_pulls(id),
  detected_at   TEXT NOT NULL
);

-- Values waiting for a person (failed sanity check or FRED mismatch, SPEC §10).
CREATE TABLE review_queue (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ref_month     TEXT NOT NULL,
  value         REAL NOT NULL,
  release_date  TEXT,
  pull_id       INTEGER NOT NULL REFERENCES source_pulls(id),
  reason        TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  resolved_at   TEXT,
  resolution    TEXT CHECK (resolution IN ('accepted', 'rejected'))
);

-- One row per month once its values are fixed (SPEC §3–§5).
CREATE TABLE periods (
  month            TEXT PRIMARY KEY,
  cpi_ref_month    TEXT NOT NULL,
  cpi_value        REAL NOT NULL,
  target           REAL NOT NULL,         -- T(M), unrounded
  start_value      REAL NOT NULL,         -- V0 = T(M-1), unrounded
  formula_version  INTEGER NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('reconstructed', 'published')),
  computed_at      TEXT NOT NULL
);

-- One row per date. The `condor` text is the official value (SPEC §5.1).
CREATE TABLE daily_values (
  date             TEXT PRIMARY KEY,
  month            TEXT NOT NULL REFERENCES periods(month),
  condor           TEXT NOT NULL,
  raw              REAL NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('reconstructed', 'published')),
  formula_version  INTEGER NOT NULL
);
CREATE INDEX daily_values_month ON daily_values(month);

-- Small mutable state: last successful run, launch date, etc. Not part of the record.
CREATE TABLE state (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- Immutability. RAISE(ABORT) rolls back the statement.
CREATE TRIGGER source_pulls_no_update BEFORE UPDATE ON source_pulls
BEGIN SELECT RAISE(ABORT, 'source_pulls is append-only'); END;
CREATE TRIGGER source_pulls_no_delete BEFORE DELETE ON source_pulls
BEGIN SELECT RAISE(ABORT, 'source_pulls is append-only'); END;

CREATE TRIGGER cpi_observations_no_update BEFORE UPDATE ON cpi_observations
BEGIN SELECT RAISE(ABORT, 'cpi_observations is append-only'); END;
CREATE TRIGGER cpi_observations_no_delete BEFORE DELETE ON cpi_observations
BEGIN SELECT RAISE(ABORT, 'cpi_observations is append-only'); END;

CREATE TRIGGER cpi_revisions_no_update BEFORE UPDATE ON cpi_revisions
BEGIN SELECT RAISE(ABORT, 'cpi_revisions is append-only'); END;
CREATE TRIGGER cpi_revisions_no_delete BEFORE DELETE ON cpi_revisions
BEGIN SELECT RAISE(ABORT, 'cpi_revisions is append-only'); END;

CREATE TRIGGER periods_no_update BEFORE UPDATE ON periods
BEGIN SELECT RAISE(ABORT, 'periods is append-only'); END;
CREATE TRIGGER periods_no_delete BEFORE DELETE ON periods
BEGIN SELECT RAISE(ABORT, 'periods is append-only'); END;

CREATE TRIGGER daily_values_no_update BEFORE UPDATE ON daily_values
BEGIN SELECT RAISE(ABORT, 'daily_values is append-only'); END;
CREATE TRIGGER daily_values_no_delete BEFORE DELETE ON daily_values
BEGIN SELECT RAISE(ABORT, 'daily_values is append-only'); END;

-- Review items may only be resolved once; nothing else about them may change.
CREATE TRIGGER review_queue_resolve_once BEFORE UPDATE ON review_queue
WHEN OLD.resolved_at IS NOT NULL
  OR NEW.ref_month IS NOT OLD.ref_month OR NEW.value IS NOT OLD.value
  OR NEW.pull_id IS NOT OLD.pull_id OR NEW.reason IS NOT OLD.reason
BEGIN SELECT RAISE(ABORT, 'review_queue items can only be resolved once'); END;
CREATE TRIGGER review_queue_no_delete BEFORE DELETE ON review_queue
BEGIN SELECT RAISE(ABORT, 'review_queue is append-only'); END;
