use axum::{
    extract::{Path, Query, State},
    Json,
};
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;

use crate::services::ownership;
use crate::errors::AppError;
use crate::repository::AppState;
use crate::repository::domain::{ChangeSource, ConfirmedShiftPlan, ConfirmedShiftPlanRepository, Unavailability, UnavailabilityRepository};
use crate::services::roster_guard::RosterChange;
use crate::services::tenant::TenantContext;
use chrono::Utc;

#[derive(Deserialize)]
pub struct ListUnavailabilitiesQuery {
    pub employee_id: Option<Uuid>,
    pub from_date: Option<String>,
    pub to_date: Option<String>,
    pub limit: Option<i32>,
    pub offset: Option<i32>,
}

pub struct UnavailabilityService;

impl UnavailabilityService {
    pub async fn list_unavailabilities(
        tenant: TenantContext,
        Query(q): Query<ListUnavailabilitiesQuery>,
        State(state): State<AppState>,
    ) -> Result<Json<Value>, AppError> {
        let unavailabilities = if let Some(employee_id) = q.employee_id {
            state
                .unavailability_repo
                .get_unavailabilities_for_employee(&tenant.0, employee_id)
                .await
                .map_err(|_| AppError::Internal)?
        } else {
            state
                .unavailability_repo
                .list_unavailabilities(&tenant.0)
                .await
                .map_err(|_| AppError::Internal)?
        };

        // Client-side date filtering if both from_date and to_date are provided
        let filtered = if let (Some(from_str), Some(to_str)) = (q.from_date, q.to_date) {
            let from_date = NaiveDate::parse_from_str(&from_str, "%Y-%m-%d")
                .map_err(|_| AppError::Validation("Invalid from_date format, use YYYY-MM-DD".into()))?;
            let to_date = NaiveDate::parse_from_str(&to_str, "%Y-%m-%d")
                .map_err(|_| AppError::Validation("Invalid to_date format, use YYYY-MM-DD".into()))?;
            unavailabilities
                .into_iter()
                .filter(|u| u.unavailable_date >= from_date && u.unavailable_date <= to_date)
                .collect()
        } else {
            unavailabilities
        };

        Ok(Json(serde_json::to_value(filtered).unwrap()))
    }

    pub async fn create_unavailability(
        tenant: TenantContext,
        change: RosterChange,
        State(state): State<AppState>,
        Json(body): Json<Value>,
    ) -> Result<Json<Value>, AppError> {
        let employee_id = body
            .get("employee_id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AppError::Validation("Missing 'employee_id'".into()))?
            .parse::<Uuid>()
            .map_err(|_| AppError::Validation("Invalid 'employee_id' UUID".into()))?;

        let unavailable_date_str = body
            .get("unavailable_date")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AppError::Validation("Missing 'unavailable_date'".into()))?;

        let unavailable_date = NaiveDate::parse_from_str(unavailable_date_str, "%Y-%m-%d")
            .map_err(|_| AppError::Validation("Invalid 'unavailable_date' format, use YYYY-MM-DD".into()))?;

        let shift_id = body
            .get("shift_id")
            .and_then(|v| v.as_str())
            .map(|s| s.parse::<Uuid>())
            .transpose()
            .map_err(|_| AppError::Validation("Invalid 'shift_id' UUID".into()))?;

        // Soft preferences (e.g. "would rather not work this day") never block
        // assignment; the optimizer may still use the day/shift under pressure,
        // at a penalty. Defaults to false, i.e. a hard block as before.
        let is_soft_preference = body
            .get("is_soft_preference")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        ownership::employee(&state, &tenant.0, employee_id).await?;
        ownership::shift(&state, &tenant.0, shift_id).await?;

        // A hard unavailability is mirrored into the roster, which follows the
        // month's status: ask first, so a refusal leaves both untouched.
        let ctx = change.ctx(&state, &tenant.0, ChangeSource::Absence).await?;
        if !is_soft_preference {
            state
                .confirmed_shift_plan_repo
                .check_roster_write(&tenant.0, &ctx, &[(employee_id, unavailable_date)])
                .await?;
        }

        let unavailability = Unavailability {
            id: Uuid::new_v4(), // Will be replaced by DB-generated ID
            employee_id,
            unavailable_date,
            shift_id,
            is_soft_preference,
        };

        let created = state
            .unavailability_repo
            .create_unavailability(&tenant.0, unavailability)
            .await
            .map_err(|_| AppError::Internal)?;

        // Mirror the unavailability as a confirmed shift plan with absence_type = 'unavailable'
        // so that planner calendar UIs display the blocked day automatically. Soft
        // preferences aren't a real absence (the optimizer may still schedule them),
        // so they're skipped here — only hard unavailability blocks the calendar.
        if !is_soft_preference {
            let now = Utc::now().naive_utc();
            let plan = ConfirmedShiftPlan {
                id: Uuid::new_v4(),
                employee_id,
                shift_id,  // propagate shift-specific flag if present
                workstation_id: None,
                date: unavailable_date,
                is_present: false,
                absence_type: Some("unavailable".to_string()),
                creation_type: "manual".to_string(),
                created_at: now,
                updated_at: now,
            };
            // Not best-effort any more: an unavailability without its roster
            // entry would hide a change from the people it affects.
            if let Err(e) = state
                .confirmed_shift_plan_repo
                .create_confirmed_shift_plan(&tenant.0, plan, &ctx)
                .await
            {
                let _ = state.unavailability_repo.delete_unavailability(&tenant.0, created.id).await;
                return Err(e);
            }
        }

        Ok(Json(serde_json::to_value(created).unwrap()))
    }

    pub async fn get_unavailability_by_id(
        tenant: TenantContext,
        Path(unavailability_id): Path<Uuid>,
        State(state): State<AppState>,
    ) -> Result<Json<Value>, AppError> {
        let unavailability = state
            .unavailability_repo
            .get_unavailability(&tenant.0, unavailability_id)
            .await
            .map_err(|_| AppError::Internal)?
            .ok_or(AppError::NotFound)?;
        Ok(Json(serde_json::to_value(unavailability).unwrap()))
    }

    pub async fn delete_unavailability(
        tenant: TenantContext,
        change: RosterChange,
        Path(unavailability_id): Path<Uuid>,
        State(state): State<AppState>,
    ) -> Result<Json<Value>, AppError> {
        // Fetch first so we can cascade-delete the mirrored confirmed plan entry.
        let unavailability = state
            .unavailability_repo
            .get_unavailability(&tenant.0, unavailability_id)
            .await
            .map_err(|_| AppError::Internal)?
            .ok_or(AppError::NotFound)?;

        // The mirrored roster entry goes too, under the month's rules. A soft
        // preference was never mirrored.
        if !unavailability.is_soft_preference {
            let ctx = change.ctx(&state, &tenant.0, ChangeSource::Absence).await?;
            state
                .confirmed_shift_plan_repo
                .delete_confirmed_shift_plans_for_employee_date_type(
                    &tenant.0,
                    unavailability.employee_id,
                    unavailability.unavailable_date,
                    "unavailable",
                    &ctx,
                )
                .await?;
        }

        state
            .unavailability_repo
            .delete_unavailability(&tenant.0, unavailability_id)
            .await
            .map_err(|_| AppError::Internal)?;

        Ok(Json(serde_json::json!({ "message": "Unavailability deleted successfully" })))
    }
}
