-- Night blocks, free Sundays (ArbZG §11) and shift-pattern goals. The defaults
-- keep today's plans: one night at a time, pattern goals off.
ALTER TABLE planner_settings
    ADD COLUMN max_consecutive_nights SMALLINT NOT NULL DEFAULT 1
        CHECK (max_consecutive_nights BETWEEN 1 AND 7),
    ADD COLUMN min_free_sundays_per_year SMALLINT NOT NULL DEFAULT 15
        CHECK (min_free_sundays_per_year BETWEEN 0 AND 52),
    ADD COLUMN isolated_day_weight INTEGER NOT NULL DEFAULT 0 CHECK (isolated_day_weight >= 0),
    ADD COLUMN backward_rotation_weight INTEGER NOT NULL DEFAULT 0 CHECK (backward_rotation_weight >= 0),
    ADD COLUMN split_weekend_weight INTEGER NOT NULL DEFAULT 0 CHECK (split_weekend_weight >= 0);
