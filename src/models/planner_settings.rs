use chrono::{NaiveDate, NaiveDateTime, NaiveTime};
use diesel::prelude::*;
use serde::{Deserialize, Serialize};

use crate::schema::planner_settings;

#[derive(Queryable, Identifiable, Serialize, Deserialize, Debug, Clone)]
#[diesel(table_name = planner_settings)]
#[diesel(primary_key(tenant_id))]
pub struct PlannerSettings {
    pub tenant_id: String,
    pub night_shift_recovery_days: i16,
    pub min_rest_hours: f64,
    pub max_consecutive_days: i16,
    pub max_working_days_per_week: i16,
    pub equality_weight: i32,
    pub priority_weight_high: i32,
    pub priority_weight_medium: i32,
    pub priority_weight_low: i32,
    pub monthly_hours_target_weight: i32,
    pub solver_time_limit_seconds: f64,
    pub solver_num_workers: i16,
    pub created_at: NaiveDateTime,
    pub updated_at: NaiveDateTime,
    pub weekly_min_hours: Option<f64>,
    pub weekly_max_hours: Option<f64>,
    pub weekly_hours_target_weight: i32,
    pub preference_weight: i32,
    pub skill_downgrade_weight: i32,
    pub fatigue_weight: i32,
    pub night_shift_fatigue_multiplier: f64,
    pub shift_continuity_weight: i32,
    pub shift_continuity_week_bonus: i32,
    pub wish_weight: i32,
    pub min_staffing_mode: String,
    pub keep_fixed_assignments: bool,
    pub personal_limits_mode: String,
    /// Weekly hours of every employee without their own value.
    pub default_weekly_working_hours: f64,
    /// Days before a month starts by which it is due to be published.
    pub publish_lead_days: i16,
    /// Days from today in which a change to a published month needs a reason.
    pub freeze_days: i16,
    /// > 0: a re-solve changes as few published employee-days as it must; 0: off.
    pub change_weight: i32,
    /// `none` or `arbzg_de`; see `planner/shift_planner/legal.py`.
    pub labor_law_profile: String,
    pub labor_law_averaging_weeks: i16,
    /// The use case picked on the settings page; a label, never read by the solver.
    pub use_case: Option<String>,
    pub auto_plan_enabled: bool,
    pub auto_plan_every_weeks: i16,
    /// 0 = Monday ... 6 = Sunday.
    pub auto_plan_weekday: i16,
    pub auto_plan_time: NaiveTime,
    pub auto_plan_start_date: Option<NaiveDate>,
    pub auto_plan_range_unit: String,
    pub auto_plan_range_count: i16,
    pub auto_plan_armed_at: Option<NaiveDateTime>,
    pub auto_plan_last_run_on: Option<NaiveDate>,
    pub auto_plan_last_outcome: Option<String>,
    pub auto_plan_last_note: Option<String>,
    pub auto_plan_last_task_id: Option<uuid::Uuid>,
    pub auto_plan_last_started_at: Option<NaiveDateTime>,
    pub fairness_horizon_months: i16,
    pub fairness_weight: i32,
    pub max_consecutive_nights: i16,
    pub min_free_sundays_per_year: i16,
    pub isolated_day_weight: i32,
    pub backward_rotation_weight: i32,
    pub split_weekend_weight: i32,
}

#[derive(Insertable, AsChangeset, Debug, Clone)]
#[diesel(table_name = planner_settings)]
pub struct NewPlannerSettings {
    pub tenant_id: String,
    pub night_shift_recovery_days: i16,
    pub min_rest_hours: f64,
    pub max_consecutive_days: i16,
    pub max_working_days_per_week: i16,
    pub equality_weight: i32,
    pub priority_weight_high: i32,
    pub priority_weight_medium: i32,
    pub priority_weight_low: i32,
    pub monthly_hours_target_weight: i32,
    pub solver_time_limit_seconds: f64,
    pub solver_num_workers: i16,
    pub weekly_min_hours: Option<f64>,
    pub weekly_max_hours: Option<f64>,
    pub weekly_hours_target_weight: i32,
    pub preference_weight: i32,
    pub skill_downgrade_weight: i32,
    pub fatigue_weight: i32,
    pub night_shift_fatigue_multiplier: f64,
    pub shift_continuity_weight: i32,
    pub shift_continuity_week_bonus: i32,
    pub wish_weight: i32,
    pub min_staffing_mode: String,
    pub keep_fixed_assignments: bool,
    pub personal_limits_mode: String,
    /// Weekly hours of every employee without their own value.
    pub default_weekly_working_hours: f64,
    /// Days before a month starts by which it is due to be published.
    pub publish_lead_days: i16,
    /// Days from today in which a change to a published month needs a reason.
    pub freeze_days: i16,
    /// Optimizer penalty per employee-day that differs from the published roster.
    pub change_weight: i32,
    pub labor_law_profile: String,
    pub labor_law_averaging_weeks: i16,
    /// Months of confirmed roster the long-term duty balance reaches back (0 = off).
    pub fairness_horizon_months: i16,
    pub fairness_weight: i32,
    /// Nights in a row before the recovery days (1 = recovery after every night).
    pub max_consecutive_nights: i16,
    pub min_free_sundays_per_year: i16,
    pub isolated_day_weight: i32,
    pub backward_rotation_weight: i32,
    pub split_weekend_weight: i32,
    // The schedule a planner sets. The columns the job writes (`auto_plan_last_*`,
    // `auto_plan_armed_at`) are not here: an upsert must never overwrite them.
    pub auto_plan_enabled: bool,
    pub auto_plan_every_weeks: i16,
    pub auto_plan_weekday: i16,
    pub auto_plan_time: NaiveTime,
    pub auto_plan_start_date: Option<NaiveDate>,
    pub auto_plan_range_unit: String,
    pub auto_plan_range_count: i16,
}

impl NewPlannerSettings {
    /// Defaults mirror `ConstraintConfig` in `planner/shift_planner/models.py`.
    pub fn defaults(tenant_id: &str) -> Self {
        Self {
            tenant_id: tenant_id.to_string(),
            night_shift_recovery_days: 2,
            min_rest_hours: 11.0,
            max_consecutive_days: 6,
            max_working_days_per_week: 5,
            equality_weight: 50000,
            priority_weight_high: 10000,
            priority_weight_medium: 1000,
            priority_weight_low: 100,
            monthly_hours_target_weight: 1000,
            solver_time_limit_seconds: 120.0,
            solver_num_workers: 8,
            weekly_min_hours: None,
            weekly_max_hours: None,
            weekly_hours_target_weight: 1000,
            preference_weight: 300,
            skill_downgrade_weight: 200,
            fatigue_weight: 100,
            night_shift_fatigue_multiplier: 2.0,
            shift_continuity_weight: 500,
            shift_continuity_week_bonus: 2000,
            wish_weight: 20000,
            min_staffing_mode: "soft".to_string(),
            keep_fixed_assignments: true,
            personal_limits_mode: "hard".to_string(),
            default_weekly_working_hours: 40.0,
            publish_lead_days: 28,
            freeze_days: 7,
            change_weight: 100000,
            labor_law_profile: "none".to_string(),
            labor_law_averaging_weeks: 24,
            fairness_horizon_months: 6,
            fairness_weight: 2000,
            max_consecutive_nights: 1,
            min_free_sundays_per_year: 15,
            isolated_day_weight: 0,
            backward_rotation_weight: 0,
            split_weekend_weight: 0,
            auto_plan_enabled: false,
            auto_plan_every_weeks: 4,
            auto_plan_weekday: 0,
            auto_plan_time: NaiveTime::from_hms_opt(2, 0, 0).expect("02:00"),
            auto_plan_start_date: None,
            auto_plan_range_unit: "weeks".to_string(),
            auto_plan_range_count: 4,
        }
    }
}
