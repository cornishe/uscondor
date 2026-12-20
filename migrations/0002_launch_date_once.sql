-- The launch date (SPEC §7.3) can be set once and never changed or removed.
-- Other keys in `state` (last_run, last_alert, site_csv_through) stay writable.
CREATE TRIGGER state_launch_date_once BEFORE INSERT ON state
WHEN NEW.key = 'launch_date' AND EXISTS (SELECT 1 FROM state WHERE key = 'launch_date')
BEGIN SELECT RAISE(ABORT, 'launch_date is already set and is permanent'); END;
CREATE TRIGGER state_launch_date_no_update BEFORE UPDATE ON state
WHEN OLD.key = 'launch_date' OR NEW.key = 'launch_date'
BEGIN SELECT RAISE(ABORT, 'launch_date is permanent'); END;
CREATE TRIGGER state_launch_date_no_delete BEFORE DELETE ON state
WHEN OLD.key = 'launch_date'
BEGIN SELECT RAISE(ABORT, 'launch_date is permanent'); END;
