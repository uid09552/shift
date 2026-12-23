use axum::{
    middleware,
    response::Json,
    routing::{delete, get, patch, post, put},
    Router,
    extract::{ State},
    http::StatusCode,
};
use serde_json::json;
use std::net::SocketAddr;

use crate::repository::{AppState, domain::PlanningTaskRepository};
use crate::telemetry;
use crate::services::{
    analysis::AnalysisService,
    audit_log::AuditLogService,
    rate_limit,
    auth,
    capability::CapabilityService,
    confirmed_shift_plan::ConfirmedShiftPlanService,
    employee::EmployeeService,
    holiday::HolidayService,
    optimizer,
    planner_settings::PlannerSettingsService,
    rotation_pattern::RotationPatternService,
    shift::ShiftService,
    shift_assignment::ShiftAssignmentService,
    shift_wish::ShiftWishService,
    shift_swap::ShiftSwapService,
    leave::LeaveService,
    notifier::NotificationService,
    open_shift::OpenShiftService,
    calendar_feed::CalendarFeedService,
    saved_view::SavedViewService,
    setup::SetupService,
    demand::DemandService,
    call_in::CallInService,
    scenario::ScenarioService,
    forecast::ForecastService,
    staffing_rules::StaffingRuleService,
    availability::AvailabilityService,
    tenant,
    unavailability::UnavailabilityService,
    user_management::UserManagementService,
    wish_settings::WishSettingsService,
    features::FeatureService,
    personal_limits::PersonalLimitsService,
    roster_month::RosterMonthService,
    roster_notice::RosterNoticeService,
    workstation::WorkstationService,
    workstation_unavailability::WorkstationUnavailabilityService,
};

pub async fn health_check(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let pool = state.pool.clone();

    let result = telemetry::db_blocking(move || {
        pool.get().is_ok()
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    if result {
        Ok(Json(json!({ "status": "ok" })))
    } else {
        Err(StatusCode::SERVICE_UNAVAILABLE)
    }
}

pub fn create_router(state: AppState) -> Router {
    // One count per organization across the routes that start a solver run.
    let solver_limit = || middleware::from_fn_with_state(state.solver_limiter.clone(), rate_limit::limit_solver_runs);

    let api_v1 = Router::new()
        // Self (current user from OIDC token)
        .route("/self", get(auth::get_self))
        // Users of the caller's organization (Keycloak-backed, shift-admin only)
        .route(
            "/users",
            get(UserManagementService::list_users).post(UserManagementService::create_user),
        )
        .route("/users/:user_id", delete(UserManagementService::remove_user))
        .route("/users/:user_id/roles", put(UserManagementService::update_user_roles))
        // Employees
        .route("/employees", get(EmployeeService::list_employees).post(EmployeeService::create_employee))
        .route("/employees/template", get(EmployeeService::download_template))
        .route("/employees/import", post(EmployeeService::import_employees))
        .route("/employees/import/preview", post(EmployeeService::preview_import))
        .route("/employees/:employee_id", get(EmployeeService::get_employee_by_id).put(EmployeeService::update_employee).delete(EmployeeService::delete_employee))
        .route("/employees/email/:email", get(EmployeeService::get_employee_by_email))
        .route(
            "/employees/:employee_id/capabilities",
            get(EmployeeService::get_employee_capabilities).post(EmployeeService::add_employee_capability),
        )
        .route(
            "/employees/:employee_id/capabilities/:capability_id",
            put(EmployeeService::set_capability_expiry),
        )
        .route("/capability-expiries", get(EmployeeService::list_capability_expiries))
        // Recurring availability: "only early shifts", "never Wednesdays", fixed days
        .route(
            "/employees/:employee_id/availability-rules",
            get(AvailabilityService::list_for_employee).post(AvailabilityService::create),
        )
        .route(
            "/employees/:employee_id/availability-rules/:rule_id",
            delete(AvailabilityService::delete),
        )
        .route("/availability-rules", get(AvailabilityService::list_all))
        .route(
            "/employees/:employee_id/available-shifts",
            get(EmployeeService::get_employee_available_shifts).post(EmployeeService::add_employee_available_shift),
        )
        .route(
            "/employees/:employee_id/personal-limits",
            get(PersonalLimitsService::get_personal_limits).put(PersonalLimitsService::update_personal_limits),
        )
        .route("/personal-limits", get(PersonalLimitsService::list_personal_limits))
        // Public holidays
        .route("/holidays", get(HolidayService::list_holidays))
        .route("/holidays/sync", post(HolidayService::sync_holidays))
        // Shifts
        .route("/shifts", get(ShiftService::list_shifts).post(ShiftService::create_shift))
        .route("/shifts/template", get(ShiftService::download_template))
        .route("/shifts/import", post(ShiftService::import_shifts))
        .route("/shifts/import/preview", post(ShiftService::preview_import))
        .route("/shifts/:shift_id", get(ShiftService::get_shift_by_id).put(ShiftService::update_shift).delete(ShiftService::delete_shift))
        .route("/shifts/:shift_id/weekday-times", post(ShiftService::set_weekday_time))
        .route("/shifts/:shift_id/weekday-times/:weekday", delete(ShiftService::delete_weekday_time))
        // Capabilities
        .route("/capabilities", get(CapabilityService::list_capabilities).post(CapabilityService::create_capability))
        .route("/capabilities/template", get(CapabilityService::download_template))
        .route("/capabilities/import", post(CapabilityService::import_capabilities))
        .route("/capabilities/import/preview", post(CapabilityService::preview_import))
        .route("/capabilities/:capability_id", get(CapabilityService::get_capability_by_id).put(CapabilityService::update_capability).delete(CapabilityService::delete_capability))
        // Workstations
        .route("/workstations", get(WorkstationService::list_workstations).post(WorkstationService::create_workstation))
        .route("/workstations/template", get(WorkstationService::download_template))
        .route("/workstations/import", post(WorkstationService::import_workstations))
        .route("/workstations/import/preview", post(WorkstationService::preview_import))
        .route(
            "/workstations/:workstation_id",
            get(WorkstationService::get_workstation_by_id).put(WorkstationService::update_workstation).delete(WorkstationService::delete_workstation),
        )
        .route(
            "/workstations/:workstation_id/availability",
            put(WorkstationService::set_workstation_availability),
        )
        .route(
            "/workstations/:workstation_id/enable",
            patch(WorkstationService::enable_workstation),
        )
        .route(
            "/workstations/:workstation_id/disable",
            patch(WorkstationService::disable_workstation),
        )
        .route(
            "/workstations/:workstation_id/required-capabilities",
            get(WorkstationService::get_workstation_required_capabilities).post(WorkstationService::add_workstation_required_capability),
        )
        .route(
            "/workstation-unavailabilities",
            get(WorkstationUnavailabilityService::list_all_workstation_unavailabilities),
        )
        .route(
            "/workstations/:workstation_id/unavailabilities",
            get(WorkstationUnavailabilityService::list_workstation_unavailabilities).post(WorkstationUnavailabilityService::create_workstation_unavailability),
        )
        .route(
            "/workstations/:workstation_id/unavailabilities/:unavailability_id",
            get(WorkstationUnavailabilityService::get_workstation_unavailability_by_id).delete(WorkstationUnavailabilityService::delete_workstation_unavailability),
        )
        // Unavailabilities
        .route("/unavailabilities", get(UnavailabilityService::list_unavailabilities).post(UnavailabilityService::create_unavailability))
        .route(
            "/unavailabilities/:unavailability_id",
            get(UnavailabilityService::get_unavailability_by_id).delete(UnavailabilityService::delete_unavailability),
        )
        // Shift Wishes
        .route("/shift-wishes", get(ShiftWishService::list_shift_wishes).post(ShiftWishService::create_shift_wish))
        .route(
            "/shift-wishes/:wish_id",
            get(ShiftWishService::get_shift_wish_by_id).delete(ShiftWishService::delete_shift_wish),
        )
        // Shift swaps: requested by an employee, accepted by the colleague, decided by a planner
        .route("/shift-swaps", get(ShiftSwapService::list_shift_swaps).post(ShiftSwapService::create_shift_swap))
        .route("/shift-swaps/pending-count", get(ShiftSwapService::pending_count))
        .route("/shift-swaps/:swap_id", get(ShiftSwapService::get_shift_swap))
        .route("/shift-swaps/:swap_id/accept", post(ShiftSwapService::accept_shift_swap))
        .route("/shift-swaps/:swap_id/decline", post(ShiftSwapService::decline_shift_swap))
        .route("/shift-swaps/:swap_id/cancel", post(ShiftSwapService::cancel_shift_swap))
        .route("/shift-swaps/:swap_id/approve", post(ShiftSwapService::approve_shift_swap))
        .route("/shift-swaps/:swap_id/reject", post(ShiftSwapService::reject_shift_swap))
        // Leave requests: an employee asks, a planner decides. Blackouts refuse a
        // request, limits only warn.
        .route("/leave-requests", get(LeaveService::list_leave_requests).post(LeaveService::create_leave_request))
        .route("/leave-requests/pending-count", get(LeaveService::pending_count))
        .route("/leave-requests/:leave_id", get(LeaveService::get_leave_request))
        .route("/leave-requests/:leave_id/cancel", post(LeaveService::cancel_leave_request))
        .route("/leave-requests/:leave_id/approve", post(LeaveService::approve_leave_request))
        .route("/leave-requests/:leave_id/reject", post(LeaveService::reject_leave_request))
        .route("/leave-requests/:leave_id/revoke", post(LeaveService::revoke_leave_request))
        .route("/leave-blackouts", get(LeaveService::list_blackouts).post(LeaveService::create_blackout))
        .route("/leave-blackouts/:blackout_id", delete(LeaveService::delete_blackout))
        .route("/leave-limits", get(LeaveService::list_limits).put(LeaveService::update_limits))
        // Open shifts: a planner offers a slot, qualified employees volunteer, a planner assigns
        .route("/open-shifts", get(OpenShiftService::list_open_shifts).post(OpenShiftService::create_open_shift))
        .route("/open-shifts/count", get(OpenShiftService::open_count))
        .route("/open-shifts/gaps", get(OpenShiftService::gaps))
        .route("/open-shifts/candidates", get(OpenShiftService::candidates))
        .route("/open-shifts/:open_shift_id/volunteer", post(OpenShiftService::volunteer))
        .route("/open-shifts/:open_shift_id/withdraw", post(OpenShiftService::withdraw))
        .route("/open-shifts/:open_shift_id/assign", post(OpenShiftService::assign))
        .route("/open-shifts/:open_shift_id/close", post(OpenShiftService::close))
        // E-mail notifications: the caller's own preferences, and the outbox for planners
        .route(
            "/notification-preferences",
            get(NotificationService::get_preferences).put(NotificationService::update_preferences),
        )
        .route("/notification-outbox", get(NotificationService::outbox))
        // Skill-mix and pairing rules: who has to, or may not, work alongside whom
        .route(
            "/skill-mix-rules",
            get(StaffingRuleService::list_skill_mix_rules).post(StaffingRuleService::create_skill_mix_rule),
        )
        .route("/skill-mix-rules/:rule_id", delete(StaffingRuleService::delete_skill_mix_rule))
        .route(
            "/pairing-rules",
            get(StaffingRuleService::list_pairing_rules).post(StaffingRuleService::create_pairing_rule),
        )
        .route("/pairing-rules/:rule_id", delete(StaffingRuleService::delete_pairing_rule))
        // The caller's own calendar feed link (self-service)
        .route(
            "/calendar-feed",
            get(CalendarFeedService::get_feed).post(CalendarFeedService::create_feed).delete(CalendarFeedService::delete_feed),
        )
        // Saved views: named filter sets per user and page (self-service)
        .route("/saved-views", get(SavedViewService::list).post(SavedViewService::create))
        .route("/saved-views/preferences", put(SavedViewService::update_preferences))
        .route("/saved-views/:view_id", put(SavedViewService::update).delete(SavedViewService::delete))
        // First-run setup checklist, and sample data for an empty tenant (admin)
        .route("/setup-status", get(SetupService::status))
        .route("/setup/sample-data", post(SetupService::sample_data))
        // Staffing demand by hour, per workstation and weekday
        .route("/workstation-demand", get(DemandService::list_all))
        .route("/workstations/:workstation_id/demand", get(DemandService::get).put(DemandService::put))
        // Minutes called in on on-call duties (recorded afterwards)
        .route("/call-ins", get(CallInService::list).put(CallInService::put))
        .route("/call-ins/:employee_id/:date", delete(CallInService::delete))
        // What-if scenarios, stored apart from real proposals
        .route("/planner/scenarios", post(ScenarioService::create).layer(solver_limit()))
        .route("/analysis/capacity-forecast", get(ForecastService::get))
        // Shift wish window (readable by everyone, writable by shift-admin only)
        .route(
            "/wish-settings",
            get(WishSettingsService::get_wish_settings).put(WishSettingsService::update_wish_settings),
        )
        // Feature toggles: which optional modules the UI offers (readable by everyone, writable by shift-admin)
        .route("/feature-flags", get(FeatureService::get).put(FeatureService::put))
        // Planner
        .route("/planner/plan", post(optimizer::trigger_plan).layer(solver_limit()))
        .route("/planner/plan/:task_id/status", get(optimizer::get_plan_status))
        .route("/planner/plan/:task_id/stop", post(optimizer::stop_plan))
        .route("/planner/plan/:task_id/cancel", post(optimizer::cancel_plan))
        .route("/planner/prepare", post(optimizer::prepare))
        .route("/planner/tasks", get(optimizer::list_tasks))
        .route("/planner/tasks/:task_id", get(optimizer::get_task).delete(optimizer::delete_task))
        .route("/planner/optimized-shifts", get(optimizer::list_optimized_shifts))
        .route("/planner/optimized-shifts/:result_id", get(optimizer::get_optimized_shift).put(optimizer::update_optimized_shift).delete(optimizer::delete_optimized_shift))
        .route("/planner/optimized-shifts/:result_id/take-as-plan", post(optimizer::take_as_plan))
        // Rotation patterns: a rhythm applied to people as fixed assignments
        .route("/rotation-patterns", get(RotationPatternService::list_patterns).post(RotationPatternService::create_pattern))
        .route(
            "/rotation-patterns/:pattern_id",
            put(RotationPatternService::update_pattern).delete(RotationPatternService::delete_pattern),
        )
        .route("/rotation-patterns/:pattern_id/apply", post(RotationPatternService::apply_pattern))
        .route("/shift-assignments", get(RotationPatternService::list_assignments))
        .route("/shift-assignments/clear", post(RotationPatternService::clear_assignments))
        .route(
            "/planner-settings",
            get(PlannerSettingsService::get_planner_settings).put(PlannerSettingsService::update_planner_settings),
        )
        // Shift Assignments
        .route(
            "/employees/:employee_id/shift-assignments",
            get(ShiftAssignmentService::get_employee_shift_assignments).post(ShiftAssignmentService::create_shift_assignment),
        )
        .route(
            "/shift-assignments/import",
            post(ShiftAssignmentService::import_shift_assignments),
        )
        .route(
            "/shift-assignments/:assignment_id",
            delete(ShiftAssignmentService::delete_shift_assignment),
        )
        // Confirmed Shift Plans
        .route(
            "/confirmed-shift-plans",
            get(ConfirmedShiftPlanService::list_confirmed_shift_plans),
        )
        .route(
            "/confirmed-shift-plans/:plan_id",
            get(ConfirmedShiftPlanService::get_confirmed_shift_plan_by_id).put(ConfirmedShiftPlanService::update_confirmed_shift_plan).delete(ConfirmedShiftPlanService::delete_confirmed_shift_plan),
        )
        .route(
            "/employees/:employee_id/confirmed-shift-plans",
            get(ConfirmedShiftPlanService::get_employee_confirmed_shift_plans).post(ConfirmedShiftPlanService::create_confirmed_shift_plan),
        )
        // Analysis
        .route(
            "/analysis/planned-hours-per-day-per-workstation",
            get(AnalysisService::get_planned_hours_per_day_per_workstation),
        )
        .route(
            "/analysis/planned-employees-per-day-per-workstation",
            get(AnalysisService::get_planned_employees_per_day_per_workstation),
        )
        .route(
            "/analysis/staffing-per-day",
            get(AnalysisService::get_staffing_per_day),
        )
        .route("/analysis/fairness", get(AnalysisService::get_fairness))
        // Analytics page facts — planners and admins only
        .route("/analysis/roster-facts", get(AnalysisService::get_roster_facts))
        .route("/analysis/change-facts", get(AnalysisService::get_change_facts))
        .route("/analysis/audit-activity", get(AnalysisService::get_audit_activity))
        .route("/analysis/planning-runs", get(AnalysisService::get_planning_runs))
        // Audit Logs
        // Roster lifecycle: month status and publish deadline
        .route("/roster-months", get(RosterMonthService::list_roster_months))
        .route("/roster-months/:month/publish", post(RosterMonthService::publish))
        .route("/roster-months/:month/unpublish", post(RosterMonthService::unpublish))
        .route("/roster-months/:month/unlock", post(RosterMonthService::unlock))
        .route("/roster-months/:month/lock", post(RosterMonthService::lock))
        // What changed in a published roster, per employee (self-service: own)
        .route("/roster-change-notices", get(RosterNoticeService::list_notices))
        .route("/roster-change-notices/unread-count", get(RosterNoticeService::unread_count))
        .route("/roster-change-notices/acknowledge", post(RosterNoticeService::acknowledge))
        .route("/audit-logs", get(AuditLogService::list_audit_logs))
        .route("/audit-logs/facets", get(AuditLogService::audit_facets))
        // What is running — version, commit, build date
        .route("/info", get(crate::services::info::get_info))
        // Resolve the request's tenant and roles from the x-access-token JWT (or the
        // default tenant and full access in dev mode) before any handler runs, and
        // reject methods the caller's roles do not cover.
        .layer(middleware::from_fn_with_state(state.clone(), tenant::authenticate))
        // Added after the layer, so it is not wrapped by it: calendar apps
        // cannot sign in, the token in the path is the key.
        .route("/calendar-feeds/:file", get(CalendarFeedService::serve_feed));

    Router::new()
        .route("/health", get(health_check))
        .nest("/api/v1", api_v1)
        // No CORS layer: browsers reach the API from the gateway's own origin
        // (`ng serve` proxies it), so no other origin is allowed to read it.
        // Applied last, so it wraps auth and sees every request and its final
        // status. No-op unless an OTLP endpoint is configured.
        .layer(middleware::from_fn(telemetry::http_trace_layer))
        .with_state(state)
}

pub async fn start_server(state: AppState, addr: SocketAddr) -> std::io::Result<()> {
    // Mark tasks stuck in 'scheduled' for more than 3 hours as failed
    let cutoff = chrono::Utc::now().naive_utc() - chrono::Duration::hours(3);
    match state.planning_task_repo.mark_stale_tasks_failed(cutoff).await {
        Ok(n) if n > 0 => println!("Marked {} stale task(s) as failed on startup", n),
        Ok(_) => {}
        Err(e) => eprintln!("Failed to cleanup stale tasks on startup: {}", e),
    }
    optimizer::start_result_subscriber(state.clone());
    let app = create_router(state);

    let listener = tokio::net::TcpListener::bind(addr).await?;
    println!("Server listening on {}", addr);
    axum::serve(listener, app).await?;

    Ok(())
}