use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct TaskResultDto {
    pub status: String,
    #[serde(default)]
    pub objective_value: f64,
    pub planning_period: PlanningPeriodResult,
    #[serde(default)]
    pub schedule: Vec<DaySchedule>,
    #[serde(default)]
    pub employee_summary: Vec<EmployeeSummary>,
    #[serde(default)]
    pub employee_plans: Vec<EmployeeDailyPlan>,
    pub message: Option<String>,
    /// Employee-days that differ from the published roster the solve was given
    /// (`TaskDTO::published_roster`); absent without one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changes_vs_published: Option<i64>,
    /// Plan-quality figures from the solver (coverage, wishes, rule breaks,
    /// fairness spread, solver time); absent on older results and infeasible runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kpis: Option<serde_json::Value>,
    /// How the run was started: `manual` (a planner) or `auto` (the schedule).
    /// Set by the backend when it stores the result; absent on older results.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    /// A what-if scenario's name and overrides (source `scenario`); absent on
    /// real proposals. Never taken as the roster.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scenario: Option<serde_json::Value>,
    /// Why there is no plan: the rules and locks that cannot all hold — rule,
    /// message and, where they apply, date, shift, workstation and employee.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub conflicts: Vec<serde_json::Value>,
    /// Which priorities this proposal follows when a run returns several:
    /// `balanced`, `wishes` or `fairest`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal: Option<String>,
    /// The run (task id) whose proposals belong together; set by the backend.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal_group: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct EmployeeDailyPlan {
    pub employee_id: String,
    pub employee_name: String,
    pub daily_plan: Vec<DailyPlanEntry>,
}

/// One day's plan entry for an employee: either "assigned" (with shift +
/// workstation details) or "free" (no shift planned for that day).
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct DailyPlanEntry {
    pub date: String,
    pub status: String,
    #[serde(default)]
    pub shift_id: Option<String>,
    #[serde(default)]
    pub shift_name: Option<String>,
    #[serde(default)]
    pub workstation_id: Option<String>,
    #[serde(default)]
    pub workstation_name: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct PlanningPeriodResult {
    pub start_date: String,
    pub end_date: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct DaySchedule {
    pub date: String,
    pub weekday: String,
    pub shifts: Vec<ShiftSchedule>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ShiftSchedule {
    pub shift_id: String,
    pub shift_name: String,
    pub assigned_dates: Vec<ShiftAssignment>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ShiftAssignment {
    pub date: String,
    pub employee_id: String,
    pub employee_name: String,
    pub workstation_id: String,
    pub workstation_name: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct EmployeeSummary {
    pub employee_id: String,
    pub employee_name: String,
    pub total_shifts: i32,
    pub night_shifts: i32,
    pub total_working_hours: f64,
    pub per_shift: Vec<EmployeeShiftSummary>,
    pub assigned_dates: Vec<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct EmployeeShiftSummary {
    pub shift_id: String,
    pub shift_name: String,
    pub total_assignments: i32,
    pub assigned_dates: Vec<String>,
}
