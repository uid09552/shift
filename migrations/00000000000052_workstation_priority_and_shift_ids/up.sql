-- The planner knows three priorities; anything else made every plan run fail.
UPDATE workstations SET priority = 'medium' WHERE priority NOT IN ('low', 'medium', 'high');
ALTER TABLE workstations ADD CONSTRAINT workstations_priority_check
    CHECK (priority IN ('low', 'medium', 'high'));

-- active_shift_ids has no foreign key: drop ids of shifts that are gone.
UPDATE workstations w
SET active_shift_ids = COALESCE(
    (SELECT array_agg(u.sid) FROM unnest(w.active_shift_ids) AS u(sid)
     WHERE EXISTS (SELECT 1 FROM shifts s WHERE s.id = u.sid AND s.tenant_id = w.tenant_id)),
    '{}');
