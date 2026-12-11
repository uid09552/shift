DELETE FROM planning_tasks WHERE source = 'scenario';
ALTER TABLE planning_tasks DROP CONSTRAINT planning_tasks_source_check;
ALTER TABLE planning_tasks ADD CONSTRAINT planning_tasks_source_check
    CHECK (source IN ('manual', 'auto'));
