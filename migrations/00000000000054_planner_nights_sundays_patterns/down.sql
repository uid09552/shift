ALTER TABLE planner_settings
    DROP COLUMN split_weekend_weight,
    DROP COLUMN backward_rotation_weight,
    DROP COLUMN isolated_day_weight,
    DROP COLUMN min_free_sundays_per_year,
    DROP COLUMN max_consecutive_nights;
