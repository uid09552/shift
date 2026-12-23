use futures_util::StreamExt;
use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::StatusCode,
    response::{Json, Response},
};
use chrono::{Local, NaiveDate, Utc};
use crate::broker::JetStreamStatus;
use crate::errors::AppError;
use crate::models::{ConstraintTask, PlanningPeriod, ShiftTask, ShiftWeekdayTimeTask, TaskDTO, TaskResultDto, EmployeeTask, WorkstationTask, WorkstationUnavailabilityRange, CapabilityTask, PreferredOffTask, ShiftWishTask, FixedShiftTask, HistoryShiftTask, PublishedShiftTask};
use crate::repository::{AppState, domain::*};
use crate::services::audit_log::{self, AuditActor};
use crate::services::roster_guard::RosterChange;
use crate::services::tenant::TenantContext;
use crate::services::workstation_unavailability::WorkstationClosures;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub const NATS_SCHEDULING_SUBJECT: &str = "scheduling";
pub const NATS_RESULTS_SUBJECT: &str = "scheduling.results";
/// What a running job reports every couple of seconds.
pub const NATS_PROGRESS_SUBJECT: &str = "scheduling.progress";
/// Steers a job: `{job_id, action}`, action `stop` or `cancel`.
pub const NATS_CONTROL_SUBJECT: &str = "scheduling.control";

/// How far a running plan is, as the planner last reported it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PlanProgressReport {
    /// `coverage` (filling slots) or `objective` (improving a complete plan).
    pub phase: String,
    /// Whether stopping now would return a plan.
    #[serde(default)]
    pub has_plan: bool,
    /// Seats below the minimum in the best plan so far.
    #[serde(default)]
    pub seats_short: Option<i64>,
    #[serde(default)]
    pub elapsed_seconds: f64,
    #[serde(default)]
    pub seconds_since_improvement: Option<f64>,
}

/// The last report of every running plan. In memory only: every backend
/// instance hears the planner itself, and after a restart the next report is
/// two seconds away.
#[derive(Clone, Default)]
pub struct PlanProgress(std::sync::Arc<std::sync::Mutex<std::collections::HashMap<Uuid, PlanProgressReport>>>);

impl PlanProgress {
    fn lock(&self) -> std::sync::MutexGuard<'_, std::collections::HashMap<Uuid, PlanProgressReport>> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn get(&self, task_id: Uuid) -> Option<PlanProgressReport> {
        self.lock().get(&task_id).cloned()
    }

    pub fn clear(&self, task_id: Uuid) {
        self.lock().remove(&task_id);
    }

    /// Takes over a progress message; anything unreadable is ignored.
    pub fn on_message(&self, payload: &[u8]) {
        #[derive(Deserialize)]
        struct Message {
            job_id: Uuid,
            #[serde(flatten)]
            report: PlanProgressReport,
        }
        if let Ok(m) = serde_json::from_slice::<Message>(payload) {
            let mut reports = self.lock();
            // A report that overtakes its result leaves a stray entry behind;
            // far more than any real queue holds, so start over.
            if reports.len() >= 1000 {
                reports.clear();
            }
            reports.insert(m.job_id, m.report);
        }
    }
}

// ── Request/Response types ───────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlanningTaskResponse {
    pub id: Uuid,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    /// `manual` (a person started the run) or `auto` (the schedule did).
    #[serde(default)]
    pub source: String,
    pub created_at: chrono::NaiveDateTime,
    pub updated_at: chrono::NaiveDateTime,
}

impl From<PlanningTaskDomain> for PlanningTaskResponse {
    fn from(t: PlanningTaskDomain) -> Self {
        Self {
            id: t.id,
            status: t.status,
            result_id: t.result_id,
            error_message: t.error_message,
            source: t.source,
            created_at: t.created_at,
            updated_at: t.updated_at,
        }
    }
}

#[derive(Serialize)]
pub struct ListTasksResponse {
    pub tasks: Vec<PlanningTaskResponse>,
    pub count: usize,
}

#[derive(Deserialize)]
pub struct ListOptimizedShiftResultsQuery {
    pub limit: Option<i32>,
    pub offset: Option<i32>,
    pub latest: Option<bool>,
    /// true: only what-if scenarios' results; otherwise real proposals only.
    pub scenarios: Option<bool>,
}

#[derive(Serialize)]
pub struct OptimizedShiftResultResponse {
    pub id: Uuid,
    pub result: TaskResultDto,
    pub creation_date: chrono::NaiveDateTime,
}

#[derive(Serialize)]
pub struct PaginatedOptimizedShiftResultsResponse {
    pub data: Vec<OptimizedShiftResultResponse>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Deserialize, Serialize)]
pub struct PlanRequest {
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub employee_ids: Option<Vec<Uuid>>,
    pub monthly_hours_target_weight: Option<u64>,
    /// How many proposals the run returns (1–3, default 1): `balanced`, then
    /// `wishes` and `fairest`. All cover the shifts equally well.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposals: Option<u8>,
}

#[derive(Serialize)]
pub struct PlanTaskResponse {
    pub task_id: Uuid,
}

#[derive(Serialize)]
pub struct PlanTaskStatusResponse {
    pub task_id: Uuid,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_id: Option<Uuid>,
    /// Why the run failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    /// While it runs: how far it is. Absent as long as it waits in the queue.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<PlanProgressReport>,
}

/// The longest period one calculation may cover. The solver's model grows
/// with every day, and a year already takes it far past any sensible time
/// limit; the UI stops at a quarter.
pub const MAX_PLANNING_DAYS: i64 = 366;

/// Refuses a period that ends before it starts or is longer than
/// [`MAX_PLANNING_DAYS`] — a mistyped year would otherwise ask for a model of
/// thousands of years and never come back.
fn check_period(start: chrono::NaiveDate, end: chrono::NaiveDate) -> Result<(), String> {
    if end < start {
        return Err(format!("The planning period ends ({end}) before it starts ({start})."));
    }
    let days = (end - start).num_days() + 1;
    if days > MAX_PLANNING_DAYS {
        return Err(format!(
            "The planning period {start} – {end} is {days} days long; at most {MAX_PLANNING_DAYS} can be planned at once."
        ));
    }
    Ok(())
}

// ── OptimizerService ─────────────────────────────────────────────────────────

/// The roster rows of `planned` employees on days whose month is published or
/// locked, as the optimizer's `published_roster`. A row without a shift (a free
/// day, an absence) is a day the employee is not working.
fn published_roster(
    rows: &[ConfirmedShiftPlan],
    statuses: &[(NaiveDate, MonthStatus)],
    planned: &std::collections::HashSet<Uuid>,
) -> Vec<PublishedShiftTask> {
    let published = |date: NaiveDate| {
        let month = month_start(date);
        statuses.iter().any(|(m, s)| *m == month && *s != MonthStatus::Draft)
    };
    rows.iter()
        .filter(|r| planned.contains(&r.employee_id) && published(r.date))
        .map(|r| {
            let working = r.is_working();
            PublishedShiftTask {
                employee_id: r.employee_id.to_string(),
                date: r.date.to_string(),
                shift_id: r.shift_id.filter(|_| working).map(|id| id.to_string()),
                workstation_id: r.workstation_id.filter(|_| working).map(|id| id.to_string()),
            }
        })
        .collect()
}

/// Days before the period whose confirmed roster goes to the optimizer as
/// `history`. Covers the longest rule that reaches back: `max_consecutive_days`
/// is at most 14, recovery days at most 7.
const HISTORY_DAYS: i64 = 14;

/// Days after the period whose confirmed roster goes along as `later_shifts`,
/// across a month end too: the same rest rules bind the period's last days.
const LATER_DAYS: i64 = 14;

/// How long a worked public holiday may wait for its replacement rest day: eight
/// weeks (ArbZG §11).
const HOLIDAY_REST_DAYS: i64 = 56;

/// First day of the confirmed roster sent as `history`: far enough back for
/// every rest rule, and for the monthly personal limits the whole calendar month
/// — of the period's first weekend, which counts for the month of its Saturday.
/// With a labor-law profile also the reference period of the 48 h average.
fn history_start(settings: &crate::repository::domain::PlannerSettingsDomain, period_start: NaiveDate) -> NaiveDate {
    let days = if settings.labor_law_profile == "none" {
        HISTORY_DAYS
    } else {
        HISTORY_DAYS.max(HOLIDAY_REST_DAYS).max(i64::from(settings.labor_law_averaging_weeks) * 7)
    };
    (period_start - chrono::Duration::days(days)).min(month_start(period_start - chrono::Duration::days(4)))
}

/// Last day of `day`'s calendar month.
fn month_end(day: NaiveDate) -> NaiveDate {
    month_start(day)
        .checked_add_months(chrono::Months::new(1))
        .and_then(|next| next.pred_opt())
        .unwrap_or(day)
}

/// Last day of the confirmed roster sent as `later_shifts`: the rest of the
/// month for the monthly personal limits, and at least [`LATER_DAYS`].
fn later_end(period_end: NaiveDate) -> NaiveDate {
    month_end(period_end).max(period_end + chrono::Duration::days(LATER_DAYS))
}

/// Per employee and calendar year touched by the period: the Sundays worked in
/// the confirmed roster outside it. On-call duty is rest time and does not count.
async fn sundays_worked(
    state: &AppState,
    tenant_id: &str,
    period: (NaiveDate, NaiveDate),
    on_call_shifts: &std::collections::HashSet<Uuid>,
) -> Result<std::collections::HashMap<Uuid, std::collections::BTreeMap<String, i32>>, AppError> {
    use chrono::Datelike;
    let year_start = NaiveDate::from_ymd_opt(period.0.year(), 1, 1).unwrap_or(period.0);
    let year_end = NaiveDate::from_ymd_opt(period.1.year(), 12, 31).unwrap_or(period.1);
    let rows = state
        .confirmed_shift_plan_repo
        .get_confirmed_shift_plans_for_date_range(tenant_id, year_start, year_end, None, None, false)
        .await?;
    let mut sundays: std::collections::HashSet<(Uuid, NaiveDate)> = Default::default();
    for row in rows {
        let outside = row.date < period.0 || row.date > period.1;
        if outside && row.is_present && row.date.weekday() == chrono::Weekday::Sun
            && row.shift_id.is_some_and(|s| !on_call_shifts.contains(&s))
        {
            sundays.insert((row.employee_id, row.date));
        }
    }
    let mut out: std::collections::HashMap<Uuid, std::collections::BTreeMap<String, i32>> = Default::default();
    for (employee, day) in sundays {
        *out.entry(employee).or_default().entry(day.year().to_string()).or_default() += 1;
    }
    Ok(out)
}

pub struct OptimizerService {
    state: AppState,
}

impl OptimizerService {
    pub fn new(state: AppState) -> Self {
        Self { state }
    }

    pub async fn build_task_dto(
        state: &AppState,
        tenant_id: &str,
        employee_filter: Option<&[Uuid]>,
        start_date: Option<&str>,
        end_date: Option<&str>,
        constraints: Option<ConstraintTask>,
    ) -> Result<TaskDTO, Box<dyn std::error::Error + Send + Sync>> {
        let shifts = state.shift_repo.list_shifts(tenant_id).await?;

        let employees = if let Some(ids) = employee_filter {
            if ids.is_empty() {
                state.employee_repo.list_employees(tenant_id, None, None).await?
            } else {
                state.employee_repo.list_employees_by_ids(tenant_id, ids).await?
            }
        } else {
            state.employee_repo.list_employees(tenant_id, None, None).await?
        };

        let workstations = state.workstation_repo.list_workstations(tenant_id).await?;

        let all_unavailabilities = state.unavailability_repo.list_unavailabilities(tenant_id).await?;
        let mut unavail_map: std::collections::HashMap<Uuid, Vec<String>> = std::collections::HashMap::new();
        let mut preferred_off_map: std::collections::HashMap<Uuid, Vec<PreferredOffTask>> = std::collections::HashMap::new();
        // Recorded absences, before the standing availability rules join them
        // below: only these lower the hours target.
        let mut absence_map: std::collections::HashMap<Uuid, Vec<String>> = std::collections::HashMap::new();
        for u in all_unavailabilities {
            if u.is_soft_preference {
                preferred_off_map.entry(u.employee_id).or_default().push(PreferredOffTask {
                    date: u.unavailable_date.to_string(),
                    shift_id: u.shift_id.map(|id| id.to_string()),
                });
            } else {
                if u.shift_id.is_none() {
                    absence_map.entry(u.employee_id).or_default().push(u.unavailable_date.to_string());
                }
                unavail_map.entry(u.employee_id).or_default().push(u.unavailable_date.to_string());
            }
        }

        // Pending leave: the employee would rather be off. A soft signal like any
        // preferred day off — it never blocks, and approval turns it into a hard
        // absence. Only the days inside the period are sent.
        let period_from = start_date.and_then(|d| d.parse::<chrono::NaiveDate>().ok());
        let period_to = end_date.and_then(|d| d.parse::<chrono::NaiveDate>().ok());
        let pending_leave = state
            .leave_repo
            .list_leave(
                tenant_id,
                crate::repository::domain::LeaveFilter {
                    statuses: vec![crate::repository::domain::leave_status::PENDING.to_string()],
                    from: period_from,
                    to: period_to,
                    ..Default::default()
                },
            )
            .await?;
        for leave in pending_leave {
            for day in crate::repository::leaverepository::days_of(leave.start_date, leave.end_date) {
                if period_from.is_some_and(|f| day < f) || period_to.is_some_and(|t| day > t) {
                    continue;
                }
                preferred_off_map.entry(leave.employee_id).or_default().push(PreferredOffTask {
                    date: day.to_string(),
                    shift_id: None,
                });
            }
        }

        // Recurring availability, expanded over the period into the terms the
        // solver already knows (see services::availability::expand).
        let mut blocked_map: std::collections::HashMap<Uuid, Vec<crate::models::BlockedShiftTask>> = std::collections::HashMap::new();
        if let (Some(from), Some(to)) = (period_from, period_to) {
            use crate::repository::domain::AvailabilityRuleRepository;
            let shift_ids: Vec<Uuid> = shifts.iter().map(|s| s.id).collect();
            let mut by_employee: std::collections::HashMap<Uuid, Vec<crate::models::AvailabilityRule>> = std::collections::HashMap::new();
            for rule in state.staffing_rule_repo.list_availability_rules(tenant_id, None).await? {
                by_employee.entry(rule.employee_id).or_default().push(rule);
            }
            for (employee_id, rules) in by_employee {
                let out = crate::services::availability::expand(&rules, &shift_ids, from, to);
                let days = unavail_map.entry(employee_id).or_default();
                days.extend(out.unavailable.iter().map(|d| d.to_string()));
                days.sort();
                days.dedup();
                blocked_map.entry(employee_id).or_default().extend(
                    out.blocked.iter().map(|(d, s)| crate::models::BlockedShiftTask { date: d.to_string(), shift_id: s.to_string() }),
                );
                preferred_off_map.entry(employee_id).or_default().extend(out.preferred_off.iter().map(|(d, s)| PreferredOffTask {
                    date: d.to_string(),
                    shift_id: s.map(|s| s.to_string()),
                }));
            }
        }

        let all_wishes = state.shift_wish_repo.list_shift_wishes(tenant_id).await?;
        let mut wish_map: std::collections::HashMap<Uuid, Vec<ShiftWishTask>> = std::collections::HashMap::new();
        for w in all_wishes {
            wish_map.entry(w.employee_id).or_default().push(ShiftWishTask {
                date: w.wish_date.to_string(),
                shift_id: w.shift_id.to_string(),
            });
        }

        // NOTE: employee skills / workstation required_skills are matched by
        // capability *name* (see employee_tasks/workstation_tasks below), not
        // UUID — so the catalog entry's `id` here must also be the name for the
        // optimizer's skill-downgrade lookup to line up with those lists.
        let capability_tasks: Vec<CapabilityTask> = state.capability_repo.list_capabilities(tenant_id).await?
            .into_iter()
            .map(|c| CapabilityTask { id: c.name, level: c.level, skill_group: c.skill_group })
            .collect();

        let all_ws_unavailabilities = state.workstation_unavailability_repo.list_workstation_unavailabilities(tenant_id).await?;
        let mut ws_unavail_map: std::collections::HashMap<Uuid, Vec<WorkstationUnavailabilityRange>> = std::collections::HashMap::new();
        for u in all_ws_unavailabilities {
            ws_unavail_map.entry(u.workstation_id).or_default().push(WorkstationUnavailabilityRange {
                from_date: u.unavailable_from.to_string(),
                to_date: u.unavailable_to.to_string(),
            });
        }

        let on_call_shifts: std::collections::HashSet<Uuid> =
            shifts.iter().filter(|s| s.duty_type == "on_call").map(|s| s.id).collect();
        let shift_tasks = Self::build_shift_tasks(shifts);
        let mut demand_map = crate::services::demand::curves_for_tenant(state, tenant_id).await?;

        let total_workstations = workstations.len();
        let workstation_tasks: Vec<WorkstationTask> = workstations.into_iter()
            .filter(|ws| ws.available && !ws.active_shift_ids.is_empty())
            .map(|ws| {
                let unavailability = ws_unavail_map.get(&ws.id).cloned().unwrap_or_default();
                WorkstationTask {
                    id: ws.id.to_string(),
                    name: ws.name,
                    required_skills: ws.required_capabilities.iter().map(|c| c.name.clone()).collect(),
                    priority: ws.priority.clone(),
                    operating_shifts: ws.active_shift_ids.iter().map(|id| id.to_string()).collect(),
                    min_employees: ws.min_employees,
                    max_employees: ws.max_employees,
                    unavailability,
                    demand: demand_map
                        .remove(&ws.id)
                        .unwrap_or_default()
                        .into_iter()
                        .map(|(weekday, hours)| crate::models::DemandCurveTask { weekday: weekday.to_string(), hours })
                        .collect(),
                }
            }).collect();

        let today = Local::now().naive_local().date();
        let period_start = start_date
            .and_then(|s| chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").ok())
            .unwrap_or(today);
        let period_end = end_date
            .and_then(|s| chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").ok())
            .unwrap_or_else(|| today.checked_add_signed(chrono::Duration::days(27)).unwrap_or(today));
        check_period(period_start, period_end)?;

        // Fixed assignments inside the period, per employee.
        let mut fixed_map: std::collections::HashMap<Uuid, Vec<FixedShiftTask>> = std::collections::HashMap::new();
        for a in state
            .shift_assignment_repo
            .list_assignments_in_range(tenant_id, None, period_start, period_end)
            .await?
        {
            fixed_map.entry(a.employee_id).or_default().push(FixedShiftTask {
                date: a.date.to_string(),
                shift_id: a.shift_id.map(|id| id.to_string()),
            });
        }

        // What was actually worked just before the period: its rest rules
        // still bind the first days (see TaskDTO::history).
        let planner_settings = state
            .planner_settings_repo
            .get_or_create_planner_settings(tenant_id)
            .await?;
        let history_start = history_start(&planner_settings, period_start);
        let history_end = period_start - chrono::Duration::days(1);
        let later_end = later_end(period_end);
        let call_ins = crate::services::call_in::minutes_in_range(state, tenant_id, history_start, history_end).await?;
        let worked = |rows: Vec<ConfirmedShiftPlan>| -> Vec<HistoryShiftTask> {
            rows.into_iter()
                .filter(|p| p.is_present)
                .filter_map(|p| {
                    p.shift_id.map(|shift_id| HistoryShiftTask {
                        employee_id: p.employee_id.to_string(),
                        date: p.date.to_string(),
                        shift_id: shift_id.to_string(),
                        called_in_minutes: on_call_shifts
                            .contains(&shift_id)
                            .then(|| call_ins.get(&(p.employee_id, p.date)).copied())
                            .flatten(),
                        workstation_id: p.workstation_id.map(|w| w.to_string()),
                    })
                })
                .collect()
        };
        let history = worked(
            state
                .confirmed_shift_plan_repo
                .get_confirmed_shift_plans_for_date_range(tenant_id, history_start, history_end, None, None, false)
                .await?,
        );
        let later_shifts = worked(
            state
                .confirmed_shift_plan_repo
                .get_confirmed_shift_plans_for_date_range(
                    tenant_id, period_end + chrono::Duration::days(1), later_end, None, None, false,
                )
                .await?,
        );
        let mut sundays_map = if planner_settings.labor_law_profile == "none" {
            Default::default()
        } else {
            sundays_worked(state, tenant_id, (period_start, period_end), &on_call_shifts).await?
        };

        // What employees have already been told for days of this period that lie
        // in published or locked months (see TaskDTO::published_roster).
        let months = state.roster_month_repo.list_roster_months(tenant_id, period_start, period_end).await?;
        let today = crate::services::roster_guard::today();
        let statuses: Vec<(NaiveDate, MonthStatus)> = months_between(period_start, period_end)
            .into_iter()
            .map(|m| (m, effective_status(months.iter().find(|r| r.month == m), m, today)))
            .collect();
        let published_rows = if statuses.iter().any(|(_, s)| *s != MonthStatus::Draft) {
            state
                .confirmed_shift_plan_repo
                .get_confirmed_shift_plans_for_date_range(tenant_id, period_start, period_end, None, None, false)
                .await?
        } else {
            Vec::new()
        };
        let planned: std::collections::HashSet<Uuid> = employees.iter().map(|e| e.id).collect();
        let published_roster = published_roster(&published_rows, &statuses, &planned);

        let holidays: Vec<String> = crate::services::holiday::dates_in_range(state, tenant_id, history_start, later_end)
            .await?
            .into_iter()
            .map(|d| d.to_string())
            .collect();

        let mut limits_map: std::collections::HashMap<Uuid, crate::repository::domain::PersonalLimitsDomain> = state
            .personal_limits_repo
            .list_personal_limits(tenant_id)
            .await?
            .into_iter()
            .map(|l| (l.employee_id, l))
            .collect();

        // Resolved here, so the planner and the agent never need the default.
        let default_weekly = state
            .planner_settings_repo
            .get_or_create_planner_settings(tenant_id)
            .await?
            .default_weekly_working_hours;

        // Long-term fairness: what each employee did over the horizon before
        // the period, and who worked which year-end holiday last year.
        let mut balance_map = crate::services::fairness_history::balances(
            state, tenant_id, period_start, planner_settings.fairness_horizon_months,
        ).await?;
        if planner_settings.fairness_horizon_months > 0 {
            for (employee_id, days) in crate::services::fairness_history::holiday_rotation(state, tenant_id, period_start, period_end).await? {
                preferred_off_map.entry(employee_id).or_default().extend(days.into_iter().map(|d| PreferredOffTask {
                    date: d.to_string(),
                    shift_id: None,
                }));
            }
        }

        let employee_tasks: Vec<EmployeeTask> = employees.into_iter()
            .map(|emp| {
                let unavailability = unavail_map.get(&emp.id).cloned().unwrap_or_default();
                let preferred_off = preferred_off_map.get(&emp.id).cloned().unwrap_or_default();
                let wishes = wish_map.get(&emp.id).cloned().unwrap_or_default();
                let fixed_shifts = fixed_map.remove(&emp.id).unwrap_or_default();
                let limits = limits_map
                    .remove(&emp.id)
                    .unwrap_or_else(|| crate::repository::domain::PersonalLimitsDomain::none(emp.id));
                EmployeeTask {
                    id: emp.id.to_string(),
                    name: emp.name,
                    // A capability that lapsed before the period is not held at
                    // all; one that lapses inside it carries its last day.
                    skills: emp
                        .capabilities
                        .iter()
                        .filter(|c| period_from.is_none_or(|from| c.valid_on(from)))
                        .map(|c| c.name.clone())
                        .collect(),
                    skill_expiry: emp
                        .capabilities
                        .iter()
                        .filter(|c| period_from.is_none_or(|from| c.valid_on(from)))
                        .filter_map(|c| {
                            let last = c.valid_until?;
                            period_to.is_none_or(|to| last < to).then(|| (c.name.clone(), last.to_string()))
                        })
                        .collect(),
                    blocked_shifts: blocked_map.remove(&emp.id).unwrap_or_default(),
                    available_shifts: emp.available_shifts.iter().map(|s| s.id.to_string()).collect(),
                    unavailability,
                    weekly_working_hours: crate::repository::domain::effective_weekly_hours(emp.weekly_working_hours, default_weekly),
                    preferred_off,
                    wishes,
                    fixed_shifts,
                    max_nights_per_month: limits.max_nights_per_month,
                    max_weekends_per_month: limits.max_weekends_per_month,
                    no_night_shifts: limits.no_night_shifts,
                    date_of_birth: limits.date_of_birth.map(|d| d.to_string()),
                    maternity_protection: limits.maternity_protection.unwrap_or(false),
                    preferred_days_off: limits.preferred_days_off.iter().map(|d| d.to_string()).collect(),
                    max_on_call_per_month: limits.max_on_call_per_month,
                    home_workstation_id: limits.home_workstation_id.map(|w| w.to_string()),
                    is_pool: limits.is_pool,
                    max_lent_per_month: limits.max_lent_per_month,
                    fairness_balance: balance_map.remove(&emp.id),
                    absence_days: absence_map.remove(&emp.id).unwrap_or_default(),
                    sundays_worked: sundays_map.remove(&emp.id).unwrap_or_default(),
                }
            }).collect();

        if workstation_tasks.is_empty() {
            return Err(format!(
                "No schedulable workstations ({} total — all are disabled or have no active shifts assigned).",
                total_workstations
            ).into());
        }
        if employee_tasks.is_empty() {
            return Err(
                "No employees found. Add at least one employee before running the optimizer.".into()
            );
        }

        eprintln!(
            "Optimizer payload: {} workstations ({} skipped), {} employees",
            workstation_tasks.len(), total_workstations - workstation_tasks.len(),
            employee_tasks.len(),
        );

        let (skill_mix_rules, pairing_rules) =
            crate::services::staffing_rules::rules_for_planning(state, tenant_id).await?;

        Ok(TaskDTO {
            planning_period: PlanningPeriod {
                start_date: period_start.to_string(),
                end_date: period_end.to_string(),
            },
            shifts: shift_tasks,
            workstations: workstation_tasks,
            employees: employee_tasks,
            capabilities: capability_tasks,
            history,
            later_shifts,
            holidays,
            published_roster,
            skill_mix_rules,
            pairing_rules,
            constraints,
        })
    }

    /// A shift counts as a night shift when any of its weekday times runs past
    /// midnight — `end_time` at or before `start_time` is how an overnight
    /// shift is stored (see `shift_weekday_times`). The optimizer uses the flag
    /// for the forced recovery days after a night shift and for the fatigue
    /// multiplier, so getting it wrong silently disables both.
    fn is_night_shift(shift: &Shift) -> bool {
        shift.weekday_times.iter().any(|wt| wt.end_time <= wt.start_time)
    }

    fn build_shift_tasks(shifts: Vec<Shift>) -> Vec<ShiftTask> {
        shifts.into_iter().map(|shift| {
            let is_night_shift = Self::is_night_shift(&shift);
            let weekday_times = shift.weekday_times.iter().map(|wt| ShiftWeekdayTimeTask {
                weekday: wt.weekday.to_string(),
                start_time: wt.start_time.to_string(),
                end_time: wt.end_time.to_string(),
                min_employees: wt.min_employees,
                max_employees: wt.max_employees,
                free_days_after_shift: wt.free_days_after_shift,
            }).collect();
            ShiftTask {
                id: shift.id.to_string(),
                name: shift.name,
                is_night_shift,
                break_minutes: shift.break_minutes,
                duty_type: shift.duty_type,
                weekday_times,
            }
        }).collect()
    }

    /// Build task DTO, store it in the DB, publish to NATS, return the task_id.
    #[tracing::instrument(
        name = "publish scheduling",
        skip_all,
        fields(
            otel.kind = "producer",
            messaging.system = "nats",
            messaging.destination.name = NATS_SCHEDULING_SUBJECT,
            messaging.message.id = %task_id,
        )
    )]
    pub async fn schedule(
        &self,
        tenant_id: &str,
        task_id: Uuid,
        employee_filter: Option<&[Uuid]>,
        start_date: Option<&str>,
        end_date: Option<&str>,
        constraints: Option<ConstraintTask>,
        source: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.state.nats_client.as_ref().ok_or("NATS client not configured")?;
        let task_dto = Self::build_task_dto(&self.state, tenant_id, employee_filter, start_date, end_date, constraints).await?;
        self.publish(tenant_id, task_id, &task_dto, source, None).await
    }

    /// Stores the task and publishes it to the planner. `scenario`, when given,
    /// rides along in the payload (the planner ignores it) and marks the result
    /// as a what-if scenario's — see services::scenario.
    pub async fn publish(
        &self,
        tenant_id: &str,
        task_id: Uuid,
        task_dto: &TaskDTO,
        source: &str,
        scenario: Option<serde_json::Value>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let nats_client = self.state.nats_client.as_ref()
            .ok_or("NATS client not configured")?;

        // Wrap with job_id so the Python can echo it back
        let mut payload_value = serde_json::to_value(task_dto)?;
        if let serde_json::Value::Object(ref mut map) = payload_value {
            map.insert("job_id".to_string(), serde_json::Value::String(task_id.to_string()));
            if let Some(scenario) = scenario {
                map.insert("scenario".to_string(), scenario);
            }
            // NATS carries no headers here, so the trace context rides along in
            // the payload: the planner picks it up and its solve shows up under
            // the request that asked for the plan.
            if let Some(traceparent) = crate::telemetry::current_traceparent() {
                map.insert("traceparent".to_string(), serde_json::Value::String(traceparent));
            }
        }
        let payload_bytes = serde_json::to_vec(&payload_value)?;

        // Store task in DB
        self.state.planning_task_repo.create_planning_task(tenant_id, task_id, payload_value, source).await?;

        // Publish to NATS JetStream (preferred) or plain NATS
        match self.state.jetstream_status {
            JetStreamStatus::Available => {
                let jetstream = async_nats::jetstream::new(nats_client.clone());
                let ack = jetstream.publish(NATS_SCHEDULING_SUBJECT, payload_bytes.into()).await?.await?;
                println!("Published task {} to JetStream (seq {})", task_id, ack.sequence);
            }
            JetStreamStatus::Unavailable => {
                nats_client.publish(NATS_SCHEDULING_SUBJECT, payload_bytes.into()).await?;
                nats_client.flush().await?;
                println!("Published task {} to NATS (plain)", task_id);
            }
        }
        crate::telemetry::metrics().messaging_published.add(
            1,
            &[opentelemetry::KeyValue::new(
                "messaging.destination.name",
                NATS_SCHEDULING_SUBJECT,
            )],
        );

        Ok(())
    }
}

// ── Background NATS result subscriber ────────────────────────────────────────

/// Spawns a long-lived tokio task that subscribes to `scheduling.results`
/// and updates planning_task status when results arrive.
pub fn start_result_subscriber(state: AppState) {
    tokio::spawn(async move {
        let Some(nats_client) = &state.nats_client else {
            println!("No NATS client — result subscriber not started");
            return;
        };

        let sub = match nats_client.subscribe(NATS_RESULTS_SUBJECT).await {
            Ok(s) => s,
            Err(e) => {
                eprintln!("Failed to subscribe to {}: {}", NATS_RESULTS_SUBJECT, e);
                return;
            }
        };
        println!("Subscribed to NATS subject '{}'", NATS_RESULTS_SUBJECT);

        match nats_client.subscribe(NATS_PROGRESS_SUBJECT).await {
            Ok(mut reports) => {
                let progress = state.plan_progress.clone();
                tokio::spawn(async move {
                    while let Some(msg) = reports.next().await {
                        progress.on_message(&msg.payload);
                    }
                });
            }
            // Plans still run and finish; only the page shows no progress.
            Err(e) => eprintln!("Failed to subscribe to {}: {}", NATS_PROGRESS_SUBJECT, e),
        }

        let mut sub = sub;
        while let Some(msg) = sub.next().await {
            let state = state.clone();
            tokio::spawn(async move {
                if let Err(e) = handle_result_message(state, &msg.payload).await {
                    eprintln!("Error handling result message: {}", e);
                }
            });
        }
        eprintln!("NATS result subscriber ended unexpectedly");
    });
}

#[tracing::instrument(
    name = "consume scheduling.results",
    skip_all,
    fields(
        otel.kind = "consumer",
        messaging.system = "nats",
        messaging.destination.name = NATS_RESULTS_SUBJECT,
    )
)]
pub async fn handle_result_message(
    state: AppState,
    payload: &[u8],
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let raw: serde_json::Value = serde_json::from_slice(payload)?;

    // Continue the trace the planner ran the solve in, so storing the result
    // shows up under the plan request rather than as a trace of its own.
    {
        use tracing_opentelemetry::OpenTelemetrySpanExt;
        // Fails only when telemetry is off and the OTel layer isn't installed.
        let _ = tracing::Span::current().set_parent(crate::telemetry::context_from_traceparent(
            raw.get("traceparent").and_then(|v| v.as_str()),
        ));
    }
    crate::telemetry::metrics().messaging_consumed.add(
        1,
        &[opentelemetry::KeyValue::new(
            "messaging.destination.name",
            NATS_RESULTS_SUBJECT,
        )],
    );

    // job_id may be absent on old/legacy messages — skip silently
    let Some(job_id_str) = raw.get("job_id").and_then(|v| v.as_str()) else {
        eprintln!("Result message missing job_id — skipping (raw: {})", raw.to_string().chars().take(200).collect::<String>());
        return Ok(());
    };
    let job_id: Uuid = job_id_str.parse()?;

    // A run belongs to the tenant that asked for it: the task row says which. The
    // server's default tenant is only the answer for a task that cannot be found
    // (a legacy message), since a background job has no token to resolve one from.
    let task = state.planning_task_repo.find_planning_task(job_id).await?;
    let tenant_id = task.as_ref().map_or(state.default_tenant_id.as_str(), |t| t.tenant_id.as_str());
    state.plan_progress.clear(job_id);

    // A job that was redelivered answers twice, and a cancelled one may still
    // answer: neither may store a plan.
    if let Some(finished) = task.as_ref().filter(|t| matches!(t.status.as_str(), "done" | "cancelled")) {
        println!("Ignored a result for task {} — already {}", job_id, finished.status);
        return Ok(());
    }

    // Check status field for errors from optimizer
    let opt_status = raw.get("status").and_then(|v| v.as_str()).unwrap_or("unknown");
    // `stopped`: a planner stopped the run before it had a first plan.
    if matches!(opt_status, "error" | "validation_error" | "stopped") {
        let msg = raw.get("message").and_then(|v| v.as_str()).unwrap_or("optimizer error").to_string();
        eprintln!("Optimizer reported error for task {}: {}", job_id, msg);
        let failed = state.planning_task_repo.update_planning_task_error(tenant_id, job_id, msg.clone()).await?;
        if let Some(task) = task.as_ref().filter(|t| failed && t.source == "auto") {
            crate::services::auto_plan::on_failure(&state, task, &msg).await;
        }
        return Ok(());
    }

    // Deserialize the result, store it, update task. With several proposals the
    // alternatives are stored first, as results of their own: the balanced one is
    // then both the task's result and the latest proposal.
    let mut result_dto: TaskResultDto = serde_json::from_value(raw.clone())?;
    let mut alternatives: Vec<TaskResultDto> = Vec::new();
    for alternative in raw.get("alternatives").and_then(|v| v.as_array()).into_iter().flatten() {
        alternatives.push(serde_json::from_value(alternative.clone())?);
    }
    if alternatives.is_empty() {
        result_dto.proposal = None;
    }
    let mut stored_ids = Vec::new();
    for dto in alternatives.iter_mut().chain(std::iter::once(&mut result_dto)) {
        dto.source = task.as_ref().map(|t| t.source.clone());
        dto.scenario = task.as_ref().and_then(|t| t.payload.get("scenario").cloned());
        dto.proposal_group = dto.proposal.is_some().then(|| job_id.to_string());
        let stored = state
            .optimized_shift_result_repo
            .create_optimized_shift_result(tenant_id, serde_json::to_value(&*dto)?)
            .await?;
        stored_ids.push(stored.id);
    }
    let result_id = *stored_ids.last().ok_or("no result stored")?;
    let completed = state.planning_task_repo.update_planning_task_done(tenant_id, job_id, result_id).await?;
    if !completed && task.is_some() {
        // Cancelled, or completed by another instance, while this one stored it.
        for id in stored_ids {
            state.optimized_shift_result_repo.delete_optimized_shift_result(tenant_id, id).await?;
        }
        println!("Dropped a result for task {} — it had finished meanwhile", job_id);
        return Ok(());
    }
    println!("Task {} done — result stored as {}", job_id, result_id);
    if let Some(task) = task.as_ref().filter(|t| t.source == "auto") {
        crate::services::auto_plan::on_result(&state, task, &result_dto).await;
    }

    Ok(())
}

// ── HTTP handlers ─────────────────────────────────────────────────────────────

/// Builds the optimizer's constraint payload from the tenant's stored planner
/// settings, letting a per-request `monthly_hours_target_weight` override the
/// stored value. Falls back to the optimizer's own built-in defaults (an empty
/// `ConstraintTask`) if the settings can't be loaded.
pub(crate) async fn build_constraints(
    state: &AppState,
    tenant_id: &str,
    monthly_hours_target_weight_override: Option<u64>,
) -> ConstraintTask {
    match state.planner_settings_repo.get_or_create_planner_settings(tenant_id).await {
        Ok(s) => {
            let mut priority_weights = std::collections::HashMap::new();
            priority_weights.insert("high".to_string(), s.priority_weight_high);
            priority_weights.insert("medium".to_string(), s.priority_weight_medium);
            priority_weights.insert("low".to_string(), s.priority_weight_low);
            ConstraintTask {
                monthly_hours_target_weight: monthly_hours_target_weight_override
                    .or(Some(s.monthly_hours_target_weight as u64)),
                night_shift_recovery_days: Some(s.night_shift_recovery_days),
                min_rest_hours: Some(s.min_rest_hours),
                max_consecutive_days: Some(s.max_consecutive_days),
                max_working_days_per_week: Some(s.max_working_days_per_week),
                equality_weight: Some(s.equality_weight),
                priority_weights: Some(priority_weights),
                solver_time_limit_seconds: Some(s.solver_time_limit_seconds),
                solver_num_workers: Some(s.solver_num_workers),
                weekly_min_hours: s.weekly_min_hours,
                weekly_max_hours: s.weekly_max_hours,
                weekly_hours_target_weight: Some(s.weekly_hours_target_weight),
                preference_weight: Some(s.preference_weight),
                skill_downgrade_weight: Some(s.skill_downgrade_weight),
                fatigue_weight: Some(s.fatigue_weight),
                night_shift_fatigue_multiplier: Some(s.night_shift_fatigue_multiplier),
                shift_continuity_weight: Some(s.shift_continuity_weight),
                shift_continuity_week_bonus: Some(s.shift_continuity_week_bonus),
                wish_weight: Some(s.wish_weight),
                min_staffing_mode: Some(s.min_staffing_mode.as_str().to_string()),
                keep_fixed_assignments: Some(s.keep_fixed_assignments),
                personal_limits_mode: Some(s.personal_limits_mode.as_str().to_string()),
                change_weight: Some(s.change_weight),
                fairness_weight: Some(if s.fairness_horizon_months > 0 { s.fairness_weight } else { 0 }),
                labor_law_profile: Some(s.labor_law_profile.clone()),
                labor_law_averaging_weeks: Some(s.labor_law_averaging_weeks),
                max_consecutive_nights: Some(s.max_consecutive_nights),
                min_free_sundays_per_year: Some(s.min_free_sundays_per_year),
                isolated_day_weight: Some(s.isolated_day_weight),
                backward_rotation_weight: Some(s.backward_rotation_weight),
                split_weekend_weight: Some(s.split_weekend_weight),
                proposals: None,
            }
        }
        Err(e) => {
            eprintln!("Failed to load planner settings for tenant {}: {} — using optimizer defaults", tenant_id, e);
            ConstraintTask {
                monthly_hours_target_weight: monthly_hours_target_weight_override,
                ..Default::default()
            }
        }
    }
}

pub async fn trigger_plan(
    tenant: TenantContext,
    actor: AuditActor,
    State(state): State<AppState>,
    Json(request): Json<PlanRequest>,
) -> Result<Json<PlanTaskResponse>, AppError> {
    if state.nats_client.is_none() {
        return Err(AppError::Internal);
    }

    let proposals = request.proposals.unwrap_or(1);
    if !(1..=3).contains(&proposals) {
        return Err(AppError::Validation("proposals must be between 1 and 3".into()));
    }
    let task_id = Uuid::new_v4();
    let employee_ids = request.employee_ids.clone();
    let start_date = request.start_date.clone();
    let end_date = request.end_date.clone();
    let mut constraints = build_constraints(&state, &tenant.0, request.monthly_hours_target_weight).await;
    constraints.proposals = Some(proposals);

    let svc = OptimizerService::new(state.clone());
    if let Err(e) = svc.schedule(
        &tenant.0,
        task_id,
        employee_ids.as_deref(),
        start_date.as_deref(),
        end_date.as_deref(),
        Some(constraints),
        "manual",
    ).await {
        let msg = e.to_string();
        eprintln!("Failed to schedule task {}: {}", task_id, msg);
        return Err(AppError::Validation(msg));
    }

    let changes = serde_json::to_string(&request).unwrap_or_default();
    audit_log::record(&state, &tenant.0, actor.0, "planner.optimize", "planning_task", Some(task_id.to_string()), Some(changes)).await;

    Ok(Json(PlanTaskResponse { task_id }))
}

pub async fn get_plan_status(
    tenant: TenantContext,
    Path(task_id): Path<Uuid>,
    State(state): State<AppState>,
) -> Result<Json<PlanTaskStatusResponse>, AppError> {
    let task = state.planning_task_repo.get_planning_task(&tenant.0, task_id).await
        .map_err(|e| { eprintln!("Failed to get task status: {}", e); AppError::Internal })?
        .ok_or(AppError::NotFound)?;

    let status = match task.status.as_str() {
        "done" => "completed",
        "error" => "failed",
        "cancelled" => "cancelled",
        _ => "running",
    };
    let progress = (status == "running").then(|| state.plan_progress.get(task_id)).flatten();

    Ok(Json(PlanTaskStatusResponse {
        task_id,
        status: status.to_string(),
        result_id: task.result_id,
        error_message: task.error_message,
        progress,
    }))
}

/// The caller's running task, or why it cannot be steered.
async fn running_task(state: &AppState, tenant_id: &str, task_id: Uuid) -> Result<PlanningTaskDomain, AppError> {
    let task = state.planning_task_repo.get_planning_task(tenant_id, task_id).await?.ok_or(AppError::NotFound)?;
    if task.status != "scheduled" {
        return Err(AppError::Conflict("This run has already finished".into()));
    }
    Ok(task)
}

async fn send_control(state: &AppState, task_id: Uuid, action: &str) -> Result<(), AppError> {
    let nats = state.nats_client.as_ref().ok_or(AppError::Internal)?;
    let payload = serde_json::json!({ "job_id": task_id, "action": action }).to_string();
    let sent = async {
        nats.publish(NATS_CONTROL_SUBJECT, payload.into()).await.map_err(|e| e.to_string())?;
        nats.flush().await.map_err(|e| e.to_string())
    }
    .await;
    sent.map_err(|e| {
        eprintln!("Failed to send '{action}' for task {task_id}: {e}");
        AppError::Internal
    })
}

/// POST /planner/plan/:task_id/stop — end the search and keep the best plan so
/// far; it arrives like any finished run. Refused while there is no plan yet.
/// (Mutations under /planner need a planner or an admin, see RoleContext.)
pub async fn stop_plan(
    tenant: TenantContext,
    actor: AuditActor,
    Path(task_id): Path<Uuid>,
    State(state): State<AppState>,
) -> Result<StatusCode, AppError> {
    running_task(&state, &tenant.0, task_id).await?;
    if !state.plan_progress.get(task_id).is_some_and(|p| p.has_plan) {
        return Err(AppError::Conflict("The run has no plan yet: wait for the first one, or cancel it".into()));
    }
    send_control(&state, task_id, "stop").await?;
    audit_log::record(&state, &tenant.0, actor.0, "planner.stop", "planning_task", Some(task_id.to_string()), None).await;
    Ok(StatusCode::ACCEPTED)
}

/// POST /planner/plan/:task_id/cancel — discard the run, waiting or running.
/// The task is cancelled even when the planner cannot be reached: whatever it
/// still sends is ignored.
pub async fn cancel_plan(
    tenant: TenantContext,
    actor: AuditActor,
    Path(task_id): Path<Uuid>,
    State(state): State<AppState>,
) -> Result<StatusCode, AppError> {
    let task = running_task(&state, &tenant.0, task_id).await?;
    if !state.planning_task_repo.cancel_planning_task(&tenant.0, task_id).await? {
        return Err(AppError::Conflict("This run has already finished".into()));
    }
    state.plan_progress.clear(task_id);
    if let Err(e) = send_control(&state, task_id, "cancel").await {
        eprintln!("Task {task_id} is cancelled, but the planner was not told: {e}");
    }
    if task.source == "auto" {
        crate::services::auto_plan::on_cancelled(&state, &task).await;
    }
    audit_log::record(&state, &tenant.0, actor.0, "planner.cancel", "planning_task", Some(task_id.to_string()), None).await;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn list_tasks(tenant: TenantContext, State(state): State<AppState>) -> Result<Json<ListTasksResponse>, AppError> {
    let tasks = state.planning_task_repo.list_planning_tasks(&tenant.0).await
        .map_err(|e| { eprintln!("Failed to list tasks: {}", e); AppError::Internal })?;
    let count = tasks.len();
    Ok(Json(ListTasksResponse {
        tasks: tasks.into_iter().map(PlanningTaskResponse::from).collect(),
        count,
    }))
}

pub async fn get_task(
    tenant: TenantContext,
    Path(task_id): Path<Uuid>,
    State(state): State<AppState>,
) -> Result<Response, AppError> {
    let task = state.planning_task_repo.get_planning_task(&tenant.0, task_id).await
        .map_err(|e| { eprintln!("Failed to get task: {}", e); AppError::Internal })?
        .ok_or(AppError::NotFound)?;
    let body = serde_json::to_vec(&PlanningTaskResponse::from(task))
        .map_err(|_| AppError::Internal)?;
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header("content-type", "application/json")
        .body(Body::from(body))
        .map_err(|_| AppError::Internal)?)
}

pub async fn list_optimized_shifts(
    tenant: TenantContext,
    Query(q): Query<ListOptimizedShiftResultsQuery>,
    State(state): State<AppState>,
) -> Result<Json<PaginatedOptimizedShiftResultsResponse>, AppError> {
    if q.latest.unwrap_or(false) {
        let latest = state.optimized_shift_result_repo.get_latest_optimized_shift_result(&tenant.0).await
            .map_err(|e| { eprintln!("Failed to get latest optimized shift result: {}", e); AppError::Internal })?;
        let data: Vec<OptimizedShiftResultResponse> = latest.into_iter().filter_map(|r| {
            let result_dto: TaskResultDto = serde_json::from_value(r.result.clone()).ok()?;
            Some(OptimizedShiftResultResponse { id: r.id, result: result_dto, creation_date: r.creation_date })
        }).collect();
        let total = if data.is_empty() { 0i64 } else { 1i64 };
        return Ok(Json(PaginatedOptimizedShiftResultsResponse { data, total, limit: 1, offset: 0 }));
    }
    let limit = q.limit.map(|l| l as i64);
    let offset = q.offset.map(|o| o as i64);
    let scenarios = q.scenarios.unwrap_or(false);
    let results = state.optimized_shift_result_repo.list_optimized_shift_results(&tenant.0, limit, offset, scenarios).await
        .map_err(|e| { eprintln!("Failed to list optimized shift results: {}", e); AppError::Internal })?;
    let total = state.optimized_shift_result_repo.count_optimized_shift_results(&tenant.0, scenarios).await
        .map_err(|e| { eprintln!("Failed to count optimized shift results: {}", e); AppError::Internal })?;
    let data: Vec<OptimizedShiftResultResponse> = results.into_iter().filter_map(|r| {
        let result_dto: TaskResultDto = serde_json::from_value(r.result.clone()).ok()?;
        Some(OptimizedShiftResultResponse { id: r.id, result: result_dto, creation_date: r.creation_date })
    }).collect();
    Ok(Json(PaginatedOptimizedShiftResultsResponse { data, total, limit: limit.unwrap_or(50), offset: offset.unwrap_or(0) }))
}

pub async fn get_optimized_shift(
    tenant: TenantContext,
    Path(result_id): Path<Uuid>,
    State(state): State<AppState>,
) -> Result<Json<OptimizedShiftResultResponse>, AppError> {
    let stored = state.optimized_shift_result_repo.get_optimized_shift_result_by_id(&tenant.0, result_id).await
        .map_err(|e| { eprintln!("Failed to get optimized shift result: {}", e); AppError::Internal })?
        .ok_or(AppError::NotFound)?;
    let result_dto: TaskResultDto = serde_json::from_value(stored.result)
        .map_err(|e| { eprintln!("Failed to deserialize stored result: {}", e); AppError::Internal })?;
    Ok(Json(OptimizedShiftResultResponse { id: stored.id, result: result_dto, creation_date: stored.creation_date }))
}

pub async fn delete_task(
    tenant: TenantContext,
    Path(task_id): Path<Uuid>,
    State(state): State<AppState>,
) -> Result<StatusCode, AppError> {
    state.planning_task_repo.delete_planning_task(&tenant.0, task_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn update_optimized_shift(
    tenant: TenantContext,
    Path(result_id): Path<Uuid>,
    State(state): State<AppState>,
    Json(request): Json<TaskResultDto>,
) -> Result<Json<OptimizedShiftResultResponse>, AppError> {
    let result_json = serde_json::to_value(&request).map_err(|_| AppError::Internal)?;
    let updated = state.optimized_shift_result_repo
        .update_optimized_shift_result(&tenant.0, result_id, result_json).await
        .map_err(|e| { eprintln!("Failed to update optimized shift result: {}", e); e })?;
    Ok(Json(OptimizedShiftResultResponse { id: updated.id, result: request, creation_date: updated.creation_date }))
}

#[derive(Deserialize)]
pub struct TakeAsPlanRequest {
    pub employee_ids: Option<Vec<Uuid>>,
    /// Only count what would change in published months; write nothing.
    #[serde(default)]
    pub dry_run: bool,
}

#[derive(Serialize)]
pub struct TakeAsPlanResponse {
    pub employee_count: usize,
    pub created: usize,
    /// Employee-days that differ from the published roster — the notices
    /// taking this plan writes (or, on a dry run, would write).
    pub changes: usize,
    pub dry_run: bool,
}

/// What a plan becomes in the confirmed roster: one entry per planned employee-day.
pub struct PlanEntries {
    /// The employees the plan covers (the ones whose period is replaced).
    pub employee_ids: Vec<Uuid>,
    /// An `assigned` day is a shift entry, a `free` day a free entry; both `automated`.
    pub entries: Vec<ConfirmedShiftPlan>,
    /// Assignments that fall on a closed or deactivated workstation, in words.
    pub closed: Vec<String>,
}

/// Turns a plan into roster entries. Shared by *Take as Plan* and the automatic
/// planner, so both confirm exactly the same thing. `closed_reason` says why a
/// workstation is closed on a day (`None` = open).
pub fn entries_from_plan(
    plans: &[crate::models::EmployeeDailyPlan],
    closed_reason: impl Fn(Uuid, NaiveDate) -> Option<String>,
    now: chrono::NaiveDateTime,
) -> PlanEntries {
    let mut out = PlanEntries { employee_ids: Vec::new(), entries: Vec::new(), closed: Vec::new() };

    for ep in plans {
        let Ok(employee_id) = ep.employee_id.parse::<Uuid>() else { continue };
        out.employee_ids.push(employee_id);

        for entry in &ep.daily_plan {
            let Ok(date) = NaiveDate::parse_from_str(&entry.date, "%Y-%m-%d") else { continue };
            match entry.status.as_str() {
                "assigned" => {
                    let Some(shift_id) = entry.shift_id.as_ref().and_then(|s| s.parse::<Uuid>().ok()) else { continue };
                    let workstation_id = entry.workstation_id.as_ref().and_then(|s| s.parse::<Uuid>().ok());
                    if let Some(reason) = workstation_id.and_then(|ws| closed_reason(ws, date)) {
                        out.closed.push(format!("{} on {date} ({reason})", ep.employee_name));
                    }
                    out.entries.push(ConfirmedShiftPlan {
                        id: Uuid::new_v4(),
                        employee_id,
                        shift_id: Some(shift_id),
                        workstation_id,
                        date,
                        is_present: true,
                        absence_type: None,
                        creation_type: "automated".to_string(),
                        created_at: now,
                        updated_at: now,
                    });
                }
                "free" => {
                    out.entries.push(ConfirmedShiftPlan {
                        id: Uuid::new_v4(),
                        employee_id,
                        shift_id: None,
                        workstation_id: None,
                        date,
                        is_present: false,
                        absence_type: Some("free".to_string()),
                        creation_type: "automated".to_string(),
                        created_at: now,
                        updated_at: now,
                    });
                }
                _ => {}
            }
        }
    }
    out
}

/// POST /planner/optimized-shifts/:result_id/take-as-plan
/// Overwrites the confirmed shift plans for the result's planning period (optionally
/// scoped to a subset of employees) with the assignments/free days from this optimized
/// result. Runs entirely server-side in one transaction, replacing what used to be a
/// per-employee load + per-entry delete/create sequence of API calls from the UI.
pub async fn take_as_plan(
    tenant: TenantContext,
    actor: AuditActor,
    change: RosterChange,
    Path(result_id): Path<Uuid>,
    State(state): State<AppState>,
    Json(request): Json<TakeAsPlanRequest>,
) -> Result<Json<TakeAsPlanResponse>, AppError> {
    let stored = state.optimized_shift_result_repo.get_optimized_shift_result_by_id(&tenant.0, result_id).await?
        .ok_or(AppError::NotFound)?;
    let result: TaskResultDto = serde_json::from_value(stored.result)
        .map_err(|_| AppError::Internal)?;
    if result.source.as_deref() == Some("scenario") {
        return Err(AppError::Conflict(
            "A what-if scenario is never taken as the roster: plan the period again with the real data".into(),
        ));
    }

    let filter_ids: Option<Vec<String>> = request.employee_ids
        .filter(|ids| !ids.is_empty())
        .map(|ids| ids.iter().map(|id| id.to_string()).collect());

    let plans: Vec<_> = match &filter_ids {
        Some(ids) => result.employee_plans.into_iter().filter(|ep| ids.contains(&ep.employee_id)).collect(),
        None => result.employee_plans,
    };
    if plans.is_empty() {
        return Err(AppError::Validation("No employee plans found for the given selection".into()));
    }

    let from_date = NaiveDate::parse_from_str(&result.planning_period.start_date, "%Y-%m-%d")
        .map_err(|_| AppError::Internal)?;
    let to_date = NaiveDate::parse_from_str(&result.planning_period.end_date, "%Y-%m-%d")
        .map_err(|_| AppError::Internal)?;

    // A proposal solved before a workstation was closed or deactivated can
    // still staff it; confirming that would put people where nobody may work.
    let closures = WorkstationClosures::load(&state, &tenant.0).await?;
    let PlanEntries { employee_ids, entries: new_plans, closed } =
        entries_from_plan(&plans, |ws, date| closures.closed_reason(ws, date), Utc::now().naive_utc());

    if !closed.is_empty() {
        let shown = closed.iter().take(3).cloned().collect::<Vec<_>>().join("; ");
        let more = closed.len().saturating_sub(3);
        return Err(AppError::Validation(format!(
            "{} assignment(s) in this proposal fall on a closed or deactivated workstation: {shown}{}. \
             Fix the proposal or plan again before taking it as the plan.",
            closed.len(),
            if more > 0 { format!("; and {more} more") } else { String::new() },
        )));
    }

    // The proposal is editable, so what it names is checked like any request.
    crate::services::ownership::roster(
        &state,
        &tenant.0,
        employee_ids.clone(),
        new_plans.iter().filter_map(|p| p.shift_id).collect::<Vec<_>>(),
        new_plans.iter().filter_map(|p| p.workstation_id).collect::<Vec<_>>(),
    )
    .await?;

    let ctx = change.ctx(&state, &tenant.0, ChangeSource::TakeAsPlan).await?;
    let changes = state.confirmed_shift_plan_repo
        .count_period_changes(&tenant.0, &employee_ids, from_date, to_date, &new_plans, ctx.today)
        .await?;
    if request.dry_run {
        return Ok(Json(TakeAsPlanResponse { employee_count: employee_ids.len(), created: 0, changes, dry_run: true }));
    }

    let created = state.confirmed_shift_plan_repo
        .replace_confirmed_shift_plans_for_period(&tenant.0, &employee_ids, from_date, to_date, new_plans, &ctx)
        .await?;

    let response = TakeAsPlanResponse { employee_count: employee_ids.len(), created: created.len(), changes, dry_run: false };
    let changes = serde_json::to_string(&response).unwrap_or_default();
    audit_log::record(&state, &tenant.0, actor.0, "planner.take_as_plan", "confirmed_shift_plan", Some(result_id.to_string()), Some(changes)).await;

    Ok(Json(response))
}

pub async fn delete_optimized_shift(
    tenant: TenantContext,
    Path(result_id): Path<Uuid>,
    State(state): State<AppState>,
) -> Result<StatusCode, AppError> {
    // Clear the result reference from any task that points to this result first,
    // so that after deletion the task list no longer shows stale View/Delete buttons.
    state.planning_task_repo.clear_task_result_id(&tenant.0, result_id).await
        .map_err(|e| { eprintln!("Failed to clear task result_id: {}", e); AppError::Internal })?;

    state.optimized_shift_result_repo.delete_optimized_shift_result(&tenant.0, result_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn prepare(
    tenant: TenantContext,
    State(state): State<AppState>,
    Json(request): Json<PlanRequest>,
) -> Result<Json<TaskDTO>, AppError> {
    let employee_filter = request.employee_ids.as_deref();
    let constraints = Some(build_constraints(&state, &tenant.0, request.monthly_hours_target_weight).await);
    match OptimizerService::build_task_dto(&state, &tenant.0, employee_filter, request.start_date.as_deref(), request.end_date.as_deref(), constraints).await {
        Ok(task_dto) => Ok(Json(task_dto)),
        // The same messages trigger_plan answers with: what is wrong with the
        // request or the ward's data, not a server fault.
        Err(e) => {
            eprintln!("Failed to prepare task DTO: {}", e);
            Err(AppError::Validation(e.to_string()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(s: &str) -> chrono::NaiveDate {
        chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }

    #[test]
    fn later_shifts_reach_past_a_month_end() {
        // Mid-month: to the end of the month, for the monthly limits.
        assert_eq!(later_end(day("2026-01-10")), day("2026-01-31"));
        // On or near the last day: still far enough for the rest rules.
        assert_eq!(later_end(day("2026-01-31")), day("2026-02-14"));
        assert_eq!(later_end(day("2026-01-25")), day("2026-02-08"));
    }

    fn roster_row(employee_id: Uuid, date: &str, shift_id: Option<Uuid>) -> ConfirmedShiftPlan {
        ConfirmedShiftPlan {
            id: Uuid::new_v4(),
            employee_id,
            shift_id,
            workstation_id: None,
            date: day(date),
            is_present: shift_id.is_some(),
            absence_type: if shift_id.is_some() { None } else { Some("free".into()) },
            creation_type: "automated".into(),
            created_at: Default::default(),
            updated_at: Default::default(),
        }
    }

    #[test]
    fn a_draft_only_period_sends_no_published_roster() {
        let anna = Uuid::new_v4();
        let rows = vec![roster_row(anna, "2026-11-03", Some(Uuid::new_v4()))];
        let statuses = vec![(day("2026-11-01"), MonthStatus::Draft)];
        let planned = [anna].into_iter().collect();
        assert!(published_roster(&rows, &statuses, &planned).is_empty());
    }

    #[test]
    fn the_published_roster_covers_published_days_of_planned_employees_only() {
        let (anna, ben, early) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let rows = vec![
            roster_row(anna, "2026-10-30", Some(early)), // published
            roster_row(anna, "2026-10-31", None),        // published, a day off
            roster_row(anna, "2026-11-02", Some(early)), // draft month
            roster_row(ben, "2026-10-30", Some(early)),  // not being planned
        ];
        let statuses = vec![(day("2026-10-01"), MonthStatus::Published), (day("2026-11-01"), MonthStatus::Draft)];
        let planned = [anna].into_iter().collect();

        let published = published_roster(&rows, &statuses, &planned);
        assert_eq!(published.len(), 2);
        assert_eq!(published[0].shift_id, Some(early.to_string()));
        assert_eq!(published[1].shift_id, None, "a free day: not working");
        assert!(published.iter().all(|p| p.employee_id == anna.to_string()));
    }

    #[test]
    fn a_period_is_at_most_a_year_and_never_backwards() {
        assert!(check_period(day("2026-09-01"), day("2026-09-28")).is_ok());
        assert!(check_period(day("2026-01-01"), day("2026-12-31")).is_ok(), "a whole year is allowed");
        assert!(check_period(day("2026-09-28"), day("2026-09-01")).is_err());
        // What typing a year into a date field passes through on the way to 2026.
        let err = check_period(day("0002-09-15"), day("2026-10-12")).unwrap_err();
        assert!(err.contains("at most 366"), "{err}");
    }
    use chrono::NaiveTime;

    fn time(h: u32, m: u32) -> NaiveTime {
        NaiveTime::from_hms_opt(h, m, 0).unwrap()
    }

    fn shift_with(times: &[(u32, u32, u32, u32)]) -> Shift {
        Shift {
            id: Uuid::new_v4(),
            name: "Test".into(),
            short_name: "T".into(),
            color: "#000000".into(),
            order: 0,
            break_minutes: 0,
            duty_type: "regular".into(),
            weekday_times: times
                .iter()
                .enumerate()
                .map(|(i, &(sh, sm, eh, em))| WeekdayTime {
                    weekday: i as i16,
                    start_time: time(sh, sm),
                    end_time: time(eh, em),
                    min_employees: 1,
                    max_employees: None,
                    free_days_after_shift: 0,
                })
                .collect(),
        }
    }

    #[test]
    fn day_shift_is_not_a_night_shift() {
        assert!(!OptimizerService::is_night_shift(&shift_with(&[(6, 0, 14, 0), (8, 0, 16, 30)])));
    }

    #[test]
    fn shift_running_past_midnight_is_a_night_shift() {
        // 22:00 → 06:00 stores an end_time earlier than its start_time.
        assert!(OptimizerService::is_night_shift(&shift_with(&[(22, 0, 6, 0)])));
    }

    #[test]
    fn one_overnight_weekday_makes_the_whole_shift_a_night_shift() {
        assert!(OptimizerService::is_night_shift(&shift_with(&[(8, 0, 16, 0), (20, 0, 4, 0)])));
    }

    #[test]
    fn shift_ending_exactly_at_midnight_is_a_night_shift() {
        // 20:00 → 00:00 ends on the next calendar day, same as any wrap.
        assert!(OptimizerService::is_night_shift(&shift_with(&[(20, 0, 0, 0)])));
    }

    #[test]
    fn shift_without_weekday_times_is_not_a_night_shift() {
        assert!(!OptimizerService::is_night_shift(&shift_with(&[])));
    }

    // ── entries_from_plan ───────────────────────────────────────────────────

    fn plan_of(employee: Uuid, shift: Uuid, workstation: Uuid) -> Vec<crate::models::EmployeeDailyPlan> {
        serde_json::from_value(serde_json::json!([{
            "employee_id": employee.to_string(),
            "employee_name": "Anna Berg",
            "daily_plan": [
                { "date": "2026-11-02", "status": "assigned", "shift_id": shift.to_string(), "workstation_id": workstation.to_string() },
                { "date": "2026-11-03", "status": "free" },
                { "date": "2026-11-04", "status": "assigned" },
                { "date": "not a date", "status": "free" },
                { "date": "2026-11-05", "status": "something-else" },
            ],
        }]))
        .unwrap()
    }

    #[test]
    fn a_plan_becomes_one_automated_entry_per_assigned_or_free_day() {
        let (employee, shift, workstation) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let now = chrono::Utc::now().naive_utc();
        let out = entries_from_plan(&plan_of(employee, shift, workstation), |_, _| None, now);

        assert_eq!(out.employee_ids, vec![employee]);
        assert!(out.closed.is_empty());
        assert_eq!(out.entries.len(), 2, "an assignment without a shift, a bad date and an unknown status are skipped");
        let (assigned, free) = (&out.entries[0], &out.entries[1]);
        assert_eq!((assigned.shift_id, assigned.workstation_id, assigned.is_present), (Some(shift), Some(workstation), true));
        assert_eq!((free.shift_id, free.absence_type.as_deref(), free.is_present), (None, Some("free"), false));
        assert!(out.entries.iter().all(|e| e.creation_type == "automated" && e.employee_id == employee));
    }

    #[test]
    fn an_assignment_on_a_closed_workstation_is_reported_with_the_person_and_day() {
        let (employee, shift, workstation) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let out = entries_from_plan(
            &plan_of(employee, shift, workstation),
            |ws, date| (ws == workstation && date.to_string() == "2026-11-02").then(|| "ICU is deactivated".to_string()),
            chrono::Utc::now().naive_utc(),
        );
        assert_eq!(out.closed, vec!["Anna Berg on 2026-11-02 (ICU is deactivated)".to_string()]);
        assert_eq!(out.entries.len(), 2, "the entries are still built; the caller decides what a closure means");
    }
}
