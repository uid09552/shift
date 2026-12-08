-- A roster write may take back an edit just made (the Schedule page's Undo):
-- its change notice says so, as a correction.
ALTER TABLE roster_change_notices DROP CONSTRAINT roster_change_notices_source_check;
ALTER TABLE roster_change_notices ADD CONSTRAINT roster_change_notices_source_check
    CHECK (source IN ('manual', 'take_as_plan', 'absence', 'swap', 'replacement', 'undo'));
