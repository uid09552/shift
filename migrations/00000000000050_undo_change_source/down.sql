UPDATE roster_change_notices SET source = 'manual' WHERE source = 'undo';
ALTER TABLE roster_change_notices DROP CONSTRAINT roster_change_notices_source_check;
ALTER TABLE roster_change_notices ADD CONSTRAINT roster_change_notices_source_check
    CHECK (source IN ('manual', 'take_as_plan', 'absence', 'swap', 'replacement'));
