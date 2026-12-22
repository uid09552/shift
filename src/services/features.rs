//! Feature toggles: which optional UI modules a tenant has switched off.
//!
//! The catalogue lives here (the UI keeps the matching routes and menu entries in
//! `shared/services/feature-catalogue.ts`). Base functionality — overview, schedule,
//! shifts, workstations, capabilities, employees, scheduler, planner settings, users —
//! is not listed and cannot be switched off. Everything is on by default.

use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

use crate::errors::AppError;
use crate::repository::featuresettingsrepository::FeatureSettingsRepository;
use crate::repository::AppState;
use crate::services::audit_log::{self, AuditActor};
use crate::services::tenant::{RoleContext, TenantContext};

/// Keys an admin may switch off.
pub const FEATURES: &[&str] = &[
    "changes",
    "leave",
    "open_shifts",
    "employee_calendar",
    "rotations",
    "scenarios",
    "fairness",
    "ontology",
    "analytics",
    "forecast",
    "staffing_rules",
    "wish_settings",
    "notifications",
    "audit_log",
];

#[derive(Serialize, Debug, PartialEq)]
pub struct FeatureSettingsResponse {
    /// Every key that can be switched.
    pub available: Vec<&'static str>,
    /// The keys that are switched off.
    pub disabled: Vec<String>,
}

#[derive(Deserialize, Debug)]
pub struct UpdateFeatureSettingsRequest {
    pub disabled: Vec<String>,
}

/// Unknown keys are refused; duplicates collapse; the order is the catalogue's.
pub fn normalise(requested: &[String]) -> Result<Vec<String>, AppError> {
    if let Some(bad) = requested.iter().find(|k| !FEATURES.contains(&k.as_str())) {
        return Err(AppError::Validation(format!("unknown feature '{bad}'")));
    }
    Ok(FEATURES.iter().filter(|k| requested.iter().any(|r| r == **k)).map(|k| k.to_string()).collect())
}

fn response(disabled: Vec<String>) -> FeatureSettingsResponse {
    // A key retired from the catalogue is dropped from what is reported.
    let disabled = disabled.into_iter().filter(|k| FEATURES.contains(&k.as_str())).collect();
    FeatureSettingsResponse { available: FEATURES.to_vec(), disabled }
}

pub struct FeatureService;

impl FeatureService {
    /// Readable by every role: the menu and the route guards need it.
    pub async fn get(tenant: TenantContext, State(state): State<AppState>) -> Result<Json<FeatureSettingsResponse>, AppError> {
        Ok(Json(response(state.feature_settings_repo.get_disabled(&tenant.0).await?)))
    }

    /// `shift-admin` only. Switching a module off hides it in the UI; its data stays.
    pub async fn put(
        tenant: TenantContext,
        roles: RoleContext,
        actor: AuditActor,
        State(state): State<AppState>,
        Json(body): Json<UpdateFeatureSettingsRequest>,
    ) -> Result<Json<FeatureSettingsResponse>, AppError> {
        if !roles.is_admin() {
            return Err(AppError::Forbidden("Only shift-admin may change the features".into()));
        }
        let disabled = normalise(&body.disabled)?;
        let stored = state.feature_settings_repo.set_disabled(&tenant.0, disabled).await?;
        let out = response(stored);
        let changes = serde_json::to_string(&out).unwrap_or_default();
        audit_log::record(&state, &tenant.0, actor.0, "feature_settings.update", "feature_settings", Some(tenant.0.clone()), Some(changes)).await;
        Ok(Json(out))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(list: &[&str]) -> Vec<String> {
        list.iter().map(|k| k.to_string()).collect()
    }

    #[test]
    fn unknown_keys_are_refused() {
        assert!(normalise(&s(&["leave", "teleport"])).is_err());
    }

    #[test]
    fn duplicates_collapse_and_the_catalogue_order_wins() {
        assert_eq!(normalise(&s(&["fairness", "leave", "leave"])).unwrap(), s(&["leave", "fairness"]));
        assert!(normalise(&[]).unwrap().is_empty());
    }

    #[test]
    fn retired_keys_are_not_reported() {
        assert_eq!(response(s(&["leave", "gone"])).disabled, s(&["leave"]));
    }

    #[test]
    fn the_catalogue_has_no_duplicates() {
        let mut sorted = FEATURES.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted.len(), FEATURES.len());
    }
}
