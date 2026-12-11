-- What-if scenario runs store source 'scenario'; the original check allowed only
-- 'manual' and 'auto', so starting one failed with a database error.
ALTER TABLE planning_tasks DROP CONSTRAINT planning_tasks_source_check;
ALTER TABLE planning_tasks ADD CONSTRAINT planning_tasks_source_check
    CHECK (source IN ('manual', 'auto', 'scenario'));
