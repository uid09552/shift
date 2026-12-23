use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct ConstraintTask {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub monthly_hours_target_weight: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub night_shift_recovery_days: Option<i16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_rest_hours: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_consecutive_days: Option<i16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_working_days_per_week: Option<i16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub equality_weight: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority_weights: Option<std::collections::HashMap<String, i32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub solver_time_limit_seconds: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub solver_num_workers: Option<i16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weekly_min_hours: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weekly_max_hours: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weekly_hours_target_weight: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preference_weight: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_downgrade_weight: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fatigue_weight: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub night_shift_fatigue_multiplier: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shift_continuity_weight: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shift_continuity_week_bonus: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wish_weight: Option<i32>,
    /// "soft" (shortfall costs) or "hard" (shortfall forbidden). See
    /// `MinStaffingMode` and the optimizer's staffing constraints.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_staffing_mode: Option<String>,
    /// `false`: the solver ignores employees' `fixed_shifts` (rotations).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keep_fixed_assignments: Option<bool>,
    /// "soft" | "hard": employees' max_nights_per_month / max_weekends_per_month.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub personal_limits_mode: Option<String>,
    /// > 0: minimise the employee-days that differ from `published_roster`
    /// right after coverage; 0: ignore it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change_weight: Option<i32>,
    /// "none" | "arbzg_de": the legal rule set the solver holds as hard rules.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub labor_law_profile: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub labor_law_averaging_weeks: Option<i16>,
    /// Weight of the long-term duty balance (`employees[].fairness_balance`); 0 = off.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fairness_weight: Option<i32>,
    /// Nights in a row before the recovery days (1–7).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_consecutive_nights: Option<i16>,
    /// Sundays a year that stay free under a labor-law profile.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_free_sundays_per_year: Option<i16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub isolated_day_weight: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backward_rotation_weight: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub split_weekend_weight: Option<i32>,
    /// How many proposals the run returns (1–3), each with other priorities.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proposals: Option<u8>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct TaskDTO {
    pub planning_period: PlanningPeriod,
    pub shifts: Vec<ShiftTask>,
    pub workstations: Vec<WorkstationTask>,
    pub employees: Vec<EmployeeTask>,
    // Capability catalog with skill-level metadata (see CapabilityTask), used
    // by the optimizer's skill-downgrade objective. Capabilities without a
    // shared skill_group never substitute for one another, so tenants that
    // don't set skill_group see no change from a plain required-skills match.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub capabilities: Vec<CapabilityTask>,
    // The confirmed roster in the days before the period (HISTORY_DAYS).
    // Read-only for the optimizer: it carries rest rules across the period
    // start — recovery after a night on the last day, rest before the first
    // morning, a streak of working days already running.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub history: Vec<HistoryShiftTask>,
    // The confirmed roster after the period, to the end of its last month and at
    // least 14 days: its rest rules bind the period's last days, and with
    // `history` it uses up the monthly personal limits.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub later_shifts: Vec<HistoryShiftTask>,
    // Public holidays (YYYY-MM-DD) from the first day of `history` to the last
    // of `later_shifts`' month. A holiday runs on its shifts' Sunday times and counts as a weekend day.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub holidays: Vec<String>,
    // The confirmed roster of the period's days that lie in published or
    // locked months — what employees have already been told. The optimizer
    // minimises the employee-days it changes right after coverage
    // (constraints.change_weight > 0), so a re-solve moves as few people as it
    // must. Days without a roster row are not included and are free to plan.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub published_roster: Vec<PublishedShiftTask>,
    // The ward's skill-mix and pairing rules (planner/shift_planner/skill_mix.py).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skill_mix_rules: Vec<SkillMixRuleTask>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pairing_rules: Vec<PairingRuleTask>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub constraints: Option<ConstraintTask>,
}

/// Who has to be on a slot; `capability` is a capability name, like employees' skills.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct SkillMixRuleTask {
    pub id: String,
    pub kind: String,
    pub count: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capability: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_group: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_level: Option<i16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shift_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workstation_id: Option<String>,
    pub mode: String,
}

/// Two employees: mentor (employee = trainee), together or apart.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct PairingRuleTask {
    pub id: String,
    pub kind: String,
    pub employee_id: String,
    pub partner_id: String,
    pub mode: String,
}

/// One employee-day of the published roster; `shift_id` null = not working.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct PublishedShiftTask {
    pub employee_id: String,
    pub date: String,
    pub shift_id: Option<String>,
    pub workstation_id: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct HistoryShiftTask {
    pub employee_id: String,
    pub date: String,
    pub shift_id: String,
    /// On an on-call duty: the minutes actually called in (working time).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub called_in_minutes: Option<i32>,
    /// Where it was worked: an overnight shift on the last day still covers
    /// the first hours of the period there (demand curves).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workstation_id: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct CapabilityTask {
    pub id: String,
    pub level: i16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_group: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct PlanningPeriod {
    pub start_date: String,
    pub end_date: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ShiftWeekdayTimeTask {
    pub weekday: String,
    pub start_time: String,
    pub end_time: String,
    pub min_employees: i16,
    pub max_employees: Option<i16>,
    pub free_days_after_shift: i16,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ShiftTask {
    pub id: String,
    pub name: String,
    pub is_night_shift: bool,
    /// Unpaid break inside the shift's span; counted off its hours.
    #[serde(default)]
    pub break_minutes: i16,
    /// `regular`, `standby` (on-site, working time) or `on_call` (from home,
    /// rest time until called in) — see planner/shift_planner/legal.py.
    #[serde(default = "regular_duty")]
    pub duty_type: String,
    pub weekday_times: Vec<ShiftWeekdayTimeTask>,
}

fn regular_duty() -> String {
    "regular".to_string()
}

/// A workstation's headcount per hour of one weekday ("0" = Monday … "6").
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct DemandCurveTask {
    pub weekday: String,
    pub hours: Vec<i16>,
}

/// What an employee already did over the fairness horizon before the period.
#[derive(Serialize, Deserialize, Debug, Clone, Default, PartialEq)]
pub struct FairnessBalanceTask {
    pub nights: i64,
    pub weekend_days: i64,
    pub holiday_shifts: i64,
    pub on_call: i64,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct WorkstationUnavailabilityRange {
    pub from_date: String,
    pub to_date: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct WorkstationTask {
    pub id: String,
    pub name: String,
    pub required_skills: Vec<String>,
    pub priority: String,
    pub operating_shifts: Vec<String>,
    pub min_employees: i16,
    pub max_employees: Option<i16>,
    #[serde(default)]
    pub unavailability: Vec<WorkstationUnavailabilityRange>,
    /// Headcount by hour; a weekday with a curve replaces `min_employees` there.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub demand: Vec<DemandCurveTask>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct PreferredOffTask {
    pub date: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shift_id: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ShiftWishTask {
    pub date: String,
    pub shift_id: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct EmployeeTask {
    pub id: String,
    pub name: String,
    pub skills: Vec<String>,
    pub available_shifts: Vec<String>,
    pub unavailability: Vec<String>,
    /// Effective contracted hours per week (own value or the tenant default);
    /// the planner prorates them to the period as × days / 7. 0 = no target.
    pub weekly_working_hours: f64,
    // Days/shifts the employee would rather not work (soft — see
    // Unavailability.is_soft_preference). Never blocks assignment.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub preferred_off: Vec<PreferredOffTask>,
    // Shifts the employee wishes to work on specific dates (soft — the
    // optimizer rewards fulfilling them via wish_weight, never forces them).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub wishes: Vec<ShiftWishTask>,
    // Fixed assignments in the period (employee_shift_assignments — rotation
    // patterns write them): work this shift that day, or with no shift, be
    // off. The optimizer keeps them ahead of every other goal and reports any
    // it cannot.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fixed_shifts: Vec<FixedShiftTask>,
    // Personal limits (employee_personal_limits). Nights and weekends are per
    // calendar month, hard or soft by constraints.personal_limits_mode;
    // no_night_shifts is always hard; preferred_days_off (weekdays "0" = Monday
    // … "6", the solver's weekday format) is soft, like preferred_off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_nights_per_month: Option<i16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_weekends_per_month: Option<i16>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub no_night_shifts: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub preferred_days_off: Vec<String>,
    // Protected-group data for the labor-law profile (JArbSchG / MuSchG).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date_of_birth: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub maternity_protection: bool,
    /// Capability name → its last valid day (YYYY-MM-DD), for the ones that
    /// lapse inside the period; after it the skill no longer counts.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub skill_expiry: std::collections::BTreeMap<String, String>,
    /// Shifts a recurring availability rule takes out on given days — hard.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blocked_shifts: Vec<BlockedShiftTask>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_on_call_per_month: Option<i16>,
    /// Home ward (workstation id), pool staff and the monthly lend cap: working
    /// on another workstation is "lent out", softly avoided; see the planner.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub home_workstation_id: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_pool: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_lent_per_month: Option<i16>,
    /// The long-term duty balance; None when fairness_horizon_months is 0.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fairness_balance: Option<FairnessBalanceTask>,
    /// Whole days recorded as absent — not what a standing availability rule
    /// takes out. Each Monday to Friday lowers the hours target by a fifth of a week.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub absence_days: Vec<String>,
    /// Year → Sundays worked in the confirmed roster outside the period; sent
    /// under a labor-law profile (ArbZG §11).
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub sundays_worked: std::collections::BTreeMap<String, i32>,
}

/// One shift on one day an employee's recurring availability rules out.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct BlockedShiftTask {
    pub date: String,
    pub shift_id: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct FixedShiftTask {
    pub date: String,
    /// None = a fixed day off.
    pub shift_id: Option<String>,
}
