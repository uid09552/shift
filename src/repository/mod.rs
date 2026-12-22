pub mod domain;
pub mod employeerepository;
pub mod shiftrepository;
pub mod shiftwishrepository;
pub mod shiftswaprepository;
pub mod shiftassignmentrepository;
pub mod confirmedshiftplanrepository;
pub mod optimizedshiftresultrepository;
pub mod planningtaskrepository;
pub mod analysisrepository;
pub mod auditlogrepository;
pub mod plannersettingsrepository;
pub mod wishsettingsrepository;
pub mod featuresettingsrepository;
pub mod rotationpatternrepository;
pub mod personallimitsrepository;
pub mod holidayrepository;
pub mod rosterrepository;
pub mod rostertracking;
pub mod leaverepository;
pub mod notificationrepository;
pub mod openshiftrepository;
pub mod calendarfeedrepository;
pub mod staffingrulerepository;
pub mod savedviewrepository;

use std::sync::Arc;
use crate::database::DbPool;
use crate::broker::JetStreamStatus;
use crate::services::keycloak::KeycloakAdmin;
use self::employeerepository::{
    DieselCapabilityRepository,
    DieselEmployeeRepository,
    DieselUnavailabilityRepository,
    DieselWorkstationRepository,
    DieselWorkstationUnavailabilityRepository,
};
use self::shiftrepository::DieselShiftRepository;
use self::shiftwishrepository::DieselShiftWishRepository;
use self::shiftswaprepository::DieselShiftSwapRepository;
use self::shiftassignmentrepository::DieselEmployeeShiftAssignmentRepository;
use self::confirmedshiftplanrepository::DieselConfirmedShiftPlanRepository;
use self::optimizedshiftresultrepository::DieselOptimizedShiftResultRepository;
use self::planningtaskrepository::DieselPlanningTaskRepository;
use self::analysisrepository::DieselAnalysisRepository;
use self::auditlogrepository::DieselAuditLogRepository;
use self::plannersettingsrepository::DieselPlannerSettingsRepository;
use self::wishsettingsrepository::DieselWishSettingsRepository;
use self::featuresettingsrepository::DieselFeatureSettingsRepository;
use self::rotationpatternrepository::DieselRotationPatternRepository;
use self::personallimitsrepository::DieselPersonalLimitsRepository;
use self::holidayrepository::DieselHolidayRepository;
use self::rosterrepository::{DieselRosterChangeNoticeRepository, DieselRosterMonthRepository};
use self::leaverepository::DieselLeaveRepository;
use self::notificationrepository::DieselNotificationRepository;
use self::openshiftrepository::DieselOpenShiftRepository;
use self::calendarfeedrepository::DieselCalendarFeedRepository;
use self::staffingrulerepository::DieselStaffingRuleRepository;
use crate::config::HolidayConfig;

#[derive(Clone)]
pub struct AppState {
    pub employee_repo: DieselEmployeeRepository,
    pub shift_repo: DieselShiftRepository,
    pub capability_repo: DieselCapabilityRepository,
    pub workstation_repo: DieselWorkstationRepository,
    pub unavailability_repo: DieselUnavailabilityRepository,
    pub shift_wish_repo: DieselShiftWishRepository,
    pub shift_swap_repo: DieselShiftSwapRepository,
    pub workstation_unavailability_repo: DieselWorkstationUnavailabilityRepository,
    pub shift_assignment_repo: DieselEmployeeShiftAssignmentRepository,
    pub confirmed_shift_plan_repo: DieselConfirmedShiftPlanRepository,
    pub optimized_shift_result_repo: DieselOptimizedShiftResultRepository,
    pub planning_task_repo: DieselPlanningTaskRepository,
    pub analysis_repo: DieselAnalysisRepository,
    pub audit_log_repo: DieselAuditLogRepository,
    pub planner_settings_repo: DieselPlannerSettingsRepository,
    pub wish_settings_repo: DieselWishSettingsRepository,
    pub feature_settings_repo: DieselFeatureSettingsRepository,
    pub rotation_pattern_repo: DieselRotationPatternRepository,
    pub personal_limits_repo: DieselPersonalLimitsRepository,
    pub holiday_repo: DieselHolidayRepository,
    pub roster_month_repo: DieselRosterMonthRepository,
    pub roster_notice_repo: DieselRosterChangeNoticeRepository,
    pub leave_repo: DieselLeaveRepository,
    pub notification_repo: DieselNotificationRepository,
    pub open_shift_repo: DieselOpenShiftRepository,
    pub calendar_feed_repo: DieselCalendarFeedRepository,
    pub staffing_rule_repo: DieselStaffingRuleRepository,
    pub saved_view_repo: self::savedviewrepository::DieselSavedViewRepository,
    /// Where and for which state holidays are fetched.
    pub holiday_config: HolidayConfig,
    pub pool: Arc<DbPool>,
    pub nats_client: Option<async_nats::Client>,
    pub jetstream_status: JetStreamStatus,
    /// How far the running plans are, by task id; see services::optimizer.
    pub plan_progress: crate::services::optimizer::PlanProgress,
    pub optimizer_url: String,
    /// The agent's base URL (e.g. `http://agent:5000`), asked for the rule
    /// warnings on a shift swap. Empty: swaps are shown without warnings.
    pub agent_url: String,
    /// Sends the queued e-mails. `None` (no `smtp.host`): notifications are
    /// switched off and nothing is queued.
    pub mailer: Option<Arc<dyn crate::services::notifier::Mailer>>,
    /// The UI's public address, for the links in e-mails (`smtp.app_url`).
    pub app_url: String,
    pub dev_mode: bool,
    pub default_tenant_id: String,
    /// Keycloak admin connection backing the user-management endpoints. `None`
    /// when the deployment configures no Keycloak — those endpoints then answer
    /// 503 instead of the server refusing to start.
    pub keycloak: Option<Arc<KeycloakAdmin>>,
    /// Verifies the `x-access-token` JWT. `None` outside dev mode refuses every request.
    pub token_verifier: Option<Arc<crate::services::token_verifier::TokenVerifier>>,
    /// Caps the solver runs an organization starts over HTTP
    /// (`server.solver_runs_per_minute`).
    pub solver_limiter: Arc<crate::services::rate_limit::RateLimiter>,
}

impl AppState {
    pub fn new(pool: Arc<DbPool>) -> Self {
        Self {
            employee_repo: DieselEmployeeRepository { pool: Arc::clone(&pool) },
            shift_repo: DieselShiftRepository { pool: Arc::clone(&pool) },
            capability_repo: DieselCapabilityRepository { pool: Arc::clone(&pool) },
            workstation_repo: DieselWorkstationRepository { pool: Arc::clone(&pool) },
            unavailability_repo: DieselUnavailabilityRepository { pool: Arc::clone(&pool) },
            shift_wish_repo: DieselShiftWishRepository { pool: Arc::clone(&pool) },
            shift_swap_repo: DieselShiftSwapRepository { pool: Arc::clone(&pool) },
            workstation_unavailability_repo: DieselWorkstationUnavailabilityRepository { pool: Arc::clone(&pool) },
            shift_assignment_repo: DieselEmployeeShiftAssignmentRepository { pool: Arc::clone(&pool) },
            confirmed_shift_plan_repo: DieselConfirmedShiftPlanRepository { pool: Arc::clone(&pool) },
            optimized_shift_result_repo: DieselOptimizedShiftResultRepository { pool: Arc::clone(&pool) },
            planning_task_repo: DieselPlanningTaskRepository { pool: Arc::clone(&pool) },
            analysis_repo: DieselAnalysisRepository { pool: Arc::clone(&pool) },
            audit_log_repo: DieselAuditLogRepository { pool: Arc::clone(&pool) },
            planner_settings_repo: DieselPlannerSettingsRepository { pool: Arc::clone(&pool) },
            wish_settings_repo: DieselWishSettingsRepository { pool: Arc::clone(&pool) },
            feature_settings_repo: DieselFeatureSettingsRepository { pool: Arc::clone(&pool) },
            rotation_pattern_repo: DieselRotationPatternRepository { pool: Arc::clone(&pool) },
            personal_limits_repo: DieselPersonalLimitsRepository { pool: Arc::clone(&pool) },
            holiday_repo: DieselHolidayRepository { pool: Arc::clone(&pool) },
            roster_month_repo: DieselRosterMonthRepository { pool: Arc::clone(&pool) },
            roster_notice_repo: DieselRosterChangeNoticeRepository { pool: Arc::clone(&pool) },
            leave_repo: DieselLeaveRepository { pool: Arc::clone(&pool) },
            notification_repo: DieselNotificationRepository { pool: Arc::clone(&pool) },
            open_shift_repo: DieselOpenShiftRepository { pool: Arc::clone(&pool) },
            calendar_feed_repo: DieselCalendarFeedRepository { pool: Arc::clone(&pool) },
            staffing_rule_repo: DieselStaffingRuleRepository { pool: Arc::clone(&pool) },
            saved_view_repo: self::savedviewrepository::DieselSavedViewRepository { pool: Arc::clone(&pool) },
            holiday_config: HolidayConfig::default(),
            pool,
            nats_client: None,
            jetstream_status: JetStreamStatus::Unavailable,
            plan_progress: Default::default(),
            optimizer_url: "http://localhost:8888".to_string(),
            agent_url: String::new(),
            mailer: None,
            app_url: String::new(),
            dev_mode: false,
            default_tenant_id: "0".to_string(),
            keycloak: None,
            token_verifier: None,
            solver_limiter: Arc::new(crate::services::rate_limit::RateLimiter::new(
                crate::config::DEFAULT_SOLVER_RUNS_PER_MINUTE,
            )),
        }
    }

    pub fn with_nats(pool: Arc<DbPool>, nats_client: async_nats::Client, jetstream_status: JetStreamStatus, optimizer_url: String) -> Self {
        Self {
            employee_repo: DieselEmployeeRepository { pool: Arc::clone(&pool) },
            shift_repo: DieselShiftRepository { pool: Arc::clone(&pool) },
            capability_repo: DieselCapabilityRepository { pool: Arc::clone(&pool) },
            workstation_repo: DieselWorkstationRepository { pool: Arc::clone(&pool) },
            unavailability_repo: DieselUnavailabilityRepository { pool: Arc::clone(&pool) },
            shift_wish_repo: DieselShiftWishRepository { pool: Arc::clone(&pool) },
            shift_swap_repo: DieselShiftSwapRepository { pool: Arc::clone(&pool) },
            workstation_unavailability_repo: DieselWorkstationUnavailabilityRepository { pool: Arc::clone(&pool) },
            shift_assignment_repo: DieselEmployeeShiftAssignmentRepository { pool: Arc::clone(&pool) },
            confirmed_shift_plan_repo: DieselConfirmedShiftPlanRepository { pool: Arc::clone(&pool) },
            optimized_shift_result_repo: DieselOptimizedShiftResultRepository { pool: Arc::clone(&pool) },
            planning_task_repo: DieselPlanningTaskRepository { pool: Arc::clone(&pool) },
            analysis_repo: DieselAnalysisRepository { pool: Arc::clone(&pool) },
            audit_log_repo: DieselAuditLogRepository { pool: Arc::clone(&pool) },
            planner_settings_repo: DieselPlannerSettingsRepository { pool: Arc::clone(&pool) },
            wish_settings_repo: DieselWishSettingsRepository { pool: Arc::clone(&pool) },
            feature_settings_repo: DieselFeatureSettingsRepository { pool: Arc::clone(&pool) },
            rotation_pattern_repo: DieselRotationPatternRepository { pool: Arc::clone(&pool) },
            personal_limits_repo: DieselPersonalLimitsRepository { pool: Arc::clone(&pool) },
            holiday_repo: DieselHolidayRepository { pool: Arc::clone(&pool) },
            roster_month_repo: DieselRosterMonthRepository { pool: Arc::clone(&pool) },
            roster_notice_repo: DieselRosterChangeNoticeRepository { pool: Arc::clone(&pool) },
            leave_repo: DieselLeaveRepository { pool: Arc::clone(&pool) },
            notification_repo: DieselNotificationRepository { pool: Arc::clone(&pool) },
            open_shift_repo: DieselOpenShiftRepository { pool: Arc::clone(&pool) },
            calendar_feed_repo: DieselCalendarFeedRepository { pool: Arc::clone(&pool) },
            staffing_rule_repo: DieselStaffingRuleRepository { pool: Arc::clone(&pool) },
            saved_view_repo: self::savedviewrepository::DieselSavedViewRepository { pool: Arc::clone(&pool) },
            holiday_config: HolidayConfig::default(),
            pool,
            nats_client: Some(nats_client),
            jetstream_status,
            plan_progress: Default::default(),
            optimizer_url,
            agent_url: String::new(),
            mailer: None,
            app_url: String::new(),
            dev_mode: false,
            default_tenant_id: "0".to_string(),
            keycloak: None,
            token_verifier: None,
            solver_limiter: Arc::new(crate::services::rate_limit::RateLimiter::new(
                crate::config::DEFAULT_SOLVER_RUNS_PER_MINUTE,
            )),
        }
    }
}
