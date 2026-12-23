use axum::{
    extract::{Multipart, Path, Query, State},
    response::Response,
    Json,
};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use uuid::Uuid;

use crate::services::ownership;
use crate::errors::AppError;
use crate::validation;
use crate::repository::AppState;
use crate::repository::domain::{CapabilityRepository, ShiftRepository, WorkstationRepository};
use crate::services::audit_log::{self, AuditActor};
use crate::services::tenant::TenantContext;
use crate::services::xlsx_io::{self, ImportField, ImportResult};

#[derive(Deserialize)]
pub struct ListWorkstationsQuery {
    pub available: Option<bool>,
    pub limit: Option<i32>,
    pub offset: Option<i32>,
}

/// The columns of the workstation import and its template, in template order.
pub const IMPORT_FIELDS: &[ImportField] = &[
    ImportField { key: "name", required: true, aliases: &["bezeichnung", "titel", "title"] },
    ImportField { key: "priority", required: false, aliases: &["prioritaet"] },
    ImportField { key: "min_employees", required: false, aliases: &["min", "minimum", "mindestbesetzung"] },
    ImportField { key: "max_employees", required: false, aliases: &["max", "maximum", "hoechstbesetzung"] },
    ImportField { key: "available", required: false, aliases: &["verfuegbar", "aktiv", "active"] },
    ImportField { key: "active_shifts", required: false, aliases: &["shifts", "schichten"] },
    ImportField { key: "required_capabilities", required: false, aliases: &["capabilities", "faehigkeiten", "qualifikationen"] },
];

/// The most people a ward can ask for per shift (and `i16` has room to spare).
const MAX_STAFF: i16 = 1000;

/// `active_shift_ids` from a request: an array of UUID strings that all name
/// shifts of this tenant. Nothing is dropped silently.
async fn checked_shift_ids(state: &AppState, tenant: &str, value: &Value) -> Result<Vec<Uuid>, AppError> {
    let items = value
        .as_array()
        .ok_or_else(|| AppError::Validation("Invalid 'active_shift_ids': expected array".into()))?;
    let mut ids = Vec::with_capacity(items.len());
    for item in items {
        let id = item
            .as_str()
            .and_then(|s| s.parse::<Uuid>().ok())
            .ok_or_else(|| AppError::Validation(format!("Invalid 'active_shift_ids' entry: {item}")))?;
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    if !ids.is_empty() {
        let known: std::collections::HashSet<Uuid> =
            state.shift_repo.list_shifts(tenant).await?.into_iter().map(|s| s.id).collect();
        if let Some(missing) = ids.iter().find(|id| !known.contains(id)) {
            return Err(AppError::Validation(format!("No such shift: {missing}")));
        }
    }
    Ok(ids)
}

pub struct WorkstationService;

impl WorkstationService {
    pub async fn list_workstations(
        tenant: TenantContext,
        Query(_q): Query<ListWorkstationsQuery>,
        State(state): State<AppState>,
    ) -> Result<Json<Value>, AppError> {
        let workstations = state
            .workstation_repo
            .list_workstations(&tenant.0)
            .await
            .map_err(|_| AppError::Internal)?;
        Ok(Json(serde_json::to_value(workstations).unwrap()))
    }

    pub async fn create_workstation(
        tenant: TenantContext,
        actor: AuditActor,
        State(state): State<AppState>,
        Json(body): Json<Value>,
    ) -> Result<Json<Value>, AppError> {
        let name = body
            .get("name")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AppError::Validation("Missing 'name'".into()))?;
        validation::max_chars("name", name, 255)?;

        let available = body
            .get("available")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);

        let active_shift_ids = match body.get("active_shift_ids") {
            Some(v) if !v.is_null() => checked_shift_ids(&state, &tenant.0, v).await?,
            _ => Vec::new(),
        };

        let priority = body
            .get("priority")
            .and_then(|v| v.as_str())
            .unwrap_or("medium");
        validation::priority(priority)?;

        let min_employees = match body.get("min_employees").and_then(|v| v.as_i64()) {
            Some(v) => validation::small_int("min_employees", v, 0, MAX_STAFF)?,
            None => 1,
        };

        let max_employees = body
            .get("max_employees")
            .and_then(|v| if v.is_null() { None } else { v.as_i64() })
            .map(|v| validation::small_int("max_employees", v, 0, MAX_STAFF))
            .transpose()?;
        if let Some(max) = max_employees {
            if max < min_employees {
                return Err(AppError::Validation(
                    "max_employees must be >= min_employees".into(),
                ));
            }
        }

        let workstation = state
            .workstation_repo
            .create_workstation(&tenant.0, name, available, active_shift_ids, priority, min_employees, max_employees)
            .await
            .map_err(|_| AppError::Internal)?;

        audit_log::record(&state, &tenant.0, actor.0, "workstation.create", "workstation", Some(workstation.id.to_string()), Some(body.to_string())).await;

        Ok(Json(serde_json::to_value(workstation).unwrap()))
    }

    pub async fn get_workstation_by_id(
        tenant: TenantContext,
        Path(workstation_id): Path<Uuid>,
        State(state): State<AppState>,
    ) -> Result<Json<Value>, AppError> {
        let workstation = state
            .workstation_repo
            .get_workstation(&tenant.0, workstation_id)
            .await
            .map_err(|_| AppError::Internal)?
            .ok_or(AppError::NotFound)?;
        Ok(Json(serde_json::to_value(workstation).unwrap()))
    }

    pub async fn update_workstation(
        tenant: TenantContext,
        actor: AuditActor,
        Path(workstation_id): Path<Uuid>,
        State(state): State<AppState>,
        Json(body): Json<Value>,
    ) -> Result<Json<Value>, AppError> {
        // Check everything first: the updates below are separate writes, so a
        // bad value must not be found halfway through.
        if let Some(name) = body.get("name").and_then(|v| v.as_str()) {
            validation::max_chars("name", name, 255)?;
        }
        if let Some(priority) = body.get("priority").and_then(|v| v.as_str()) {
            validation::priority(priority)?;
        }
        let checked_ids = match body.get("active_shift_ids") {
            Some(v) if !v.is_null() => Some(checked_shift_ids(&state, &tenant.0, v).await?),
            Some(_) => Some(Vec::new()),
            None => None,
        };
        let min_in = body.get("min_employees").and_then(|v| v.as_i64())
            .map(|v| validation::small_int("min_employees", v, 0, MAX_STAFF)).transpose()?;
        let max_in = match body.get("max_employees") {
            Some(v) if !v.is_null() => v.as_i64().map(|v| validation::small_int("max_employees", v, 0, MAX_STAFF)).transpose()?,
            _ => None,
        };

        // Update availability if provided
        if let Some(available) = body.get("available").and_then(|v| v.as_bool()) {
            state
                .workstation_repo
                .set_workstation_availability(&tenant.0, workstation_id, available)
                .await
                .map_err(|_| AppError::Internal)?;
        }

        // Update active shifts if provided
        if let Some(active_shift_ids) = checked_ids {
            state
                .workstation_repo
                .set_workstation_active_shifts(&tenant.0, workstation_id, active_shift_ids)
                .await
                .map_err(|_| AppError::Internal)?;
        }

        // Update priority if provided
        if let Some(priority) = body.get("priority").and_then(|v| v.as_str()) {
            state
                .workstation_repo
                .set_workstation_priority(&tenant.0, workstation_id, priority)
                .await
                .map_err(|_| AppError::Internal)?;
        }

        // Update staffing limits if provided
        if body.get("min_employees").is_some() || body.get("max_employees").is_some() {
            let current = state
                .workstation_repo
                .get_workstation(&tenant.0, workstation_id)
                .await
                .map_err(|_| AppError::Internal)?
                .ok_or(AppError::NotFound)?;

            let min_employees = min_in.unwrap_or(current.min_employees);

            let max_employees = if let Some(v) = body.get("max_employees") {
                if v.is_null() { None } else { max_in }
            } else {
                current.max_employees
            };
            if let Some(max) = max_employees {
                if max < min_employees {
                    return Err(AppError::Validation(
                        "max_employees must be >= min_employees".into(),
                    ));
                }
            }

            state
                .workstation_repo
                .set_workstation_staffing(&tenant.0, workstation_id, min_employees, max_employees)
                .await
                .map_err(|_| AppError::Internal)?;
        }

        // Return the updated workstation
        let workstation = state
            .workstation_repo
            .get_workstation(&tenant.0, workstation_id)
            .await
            .map_err(|_| AppError::Internal)?
            .ok_or(AppError::NotFound)?;

        audit_log::record(&state, &tenant.0, actor.0, "workstation.update", "workstation", Some(workstation_id.to_string()), Some(body.to_string())).await;

        Ok(Json(serde_json::to_value(workstation).unwrap()))
    }

    pub async fn enable_workstation(
        tenant: TenantContext,
        Path(workstation_id): Path<Uuid>,
        State(state): State<AppState>,
    ) -> Result<Json<Value>, AppError> {
        state.workstation_repo
            .set_workstation_availability(&tenant.0, workstation_id, true)
            .await
            .map_err(|_| AppError::Internal)?;
        let workstation = state.workstation_repo
            .get_workstation(&tenant.0, workstation_id)
            .await
            .map_err(|_| AppError::Internal)?
            .ok_or(AppError::NotFound)?;
        Ok(Json(serde_json::to_value(workstation).unwrap()))
    }

    pub async fn disable_workstation(
        tenant: TenantContext,
        Path(workstation_id): Path<Uuid>,
        State(state): State<AppState>,
    ) -> Result<Json<Value>, AppError> {
        state.workstation_repo
            .set_workstation_availability(&tenant.0, workstation_id, false)
            .await
            .map_err(|_| AppError::Internal)?;
        let workstation = state.workstation_repo
            .get_workstation(&tenant.0, workstation_id)
            .await
            .map_err(|_| AppError::Internal)?
            .ok_or(AppError::NotFound)?;
        Ok(Json(serde_json::to_value(workstation).unwrap()))
    }

    pub async fn set_workstation_availability(
        tenant: TenantContext,
        Path(workstation_id): Path<Uuid>,
        State(state): State<AppState>,
        Json(body): Json<Value>,
    ) -> Result<Json<Value>, AppError> {
        let available = body
            .get("available")
            .and_then(|v| v.as_bool())
            .ok_or_else(|| AppError::Validation("Missing 'available'".into()))?;

        state
            .workstation_repo
            .set_workstation_availability(&tenant.0, workstation_id, available)
            .await
            .map_err(|_| AppError::Internal)?;

        // Also update active_shift_ids if provided
        if let Some(v) = body.get("active_shift_ids") {
            let active_shift_ids = if v.is_null() { Vec::new() } else { checked_shift_ids(&state, &tenant.0, v).await? };
            state
                .workstation_repo
                .set_workstation_active_shifts(&tenant.0, workstation_id, active_shift_ids)
                .await
                .map_err(|_| AppError::Internal)?;
        }

        // Return the updated workstation
        let workstation = state
            .workstation_repo
            .get_workstation(&tenant.0, workstation_id)
            .await
            .map_err(|_| AppError::Internal)?
            .ok_or(AppError::NotFound)?;

        Ok(Json(serde_json::to_value(workstation).unwrap()))
    }

    pub async fn get_workstation_required_capabilities(
        tenant: TenantContext,
        Path(workstation_id): Path<Uuid>,
        State(state): State<AppState>,
    ) -> Result<Json<Value>, AppError> {
        let capabilities = state
            .workstation_repo
            .list_required_capabilities(&tenant.0, workstation_id)
            .await
            .map_err(|_| AppError::Internal)?;
        Ok(Json(serde_json::to_value(capabilities).unwrap()))
    }

    pub async fn add_workstation_required_capability(
        tenant: TenantContext,
        Path(workstation_id): Path<Uuid>,
        State(state): State<AppState>,
        Json(body): Json<Value>,
    ) -> Result<Json<Value>, AppError> {
        let capability_id = body
            .get("capability_id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AppError::Validation("Missing 'capability_id'".into()))?
            .parse::<Uuid>()
            .map_err(|_| AppError::Validation("Invalid 'capability_id' UUID".into()))?;

        ownership::workstation(&state, &tenant.0, Some(workstation_id)).await?;
        ownership::capability(&state, &tenant.0, capability_id).await?;

        state
            .workstation_repo
            .add_required_capability(&tenant.0, workstation_id, capability_id)
            .await
            .map_err(|_| AppError::Internal)?;

        Ok(Json(serde_json::json!({ "message": "Capability added successfully" })))
    }

    pub async fn delete_workstation(
        tenant: TenantContext,
        actor: AuditActor,
        Path(workstation_id): Path<Uuid>,
        State(state): State<AppState>,
    ) -> Result<Json<Value>, AppError> {
        let name = state.workstation_repo.get_workstation(&tenant.0, workstation_id).await.ok().flatten().map(|x| x.name);
        state
            .workstation_repo
            .delete_workstation(&tenant.0, workstation_id)
            .await?;
        audit_log::record(&state, &tenant.0, actor.0, "workstation.delete", "workstation", Some(workstation_id.to_string()), audit_log::deleted_name(name)).await;
        Ok(Json(serde_json::json!({ "message": "Workstation deleted successfully" })))
    }

    pub async fn download_template(_tenant: TenantContext) -> Result<Response, AppError> {
        let bytes = xlsx_io::template_for(IMPORT_FIELDS)?;
        Ok(xlsx_io::xlsx_download_response(bytes, "workstations_template.xlsx"))
    }

    /// POST /workstations/import/preview — how an upload would be read, nothing written.
    pub async fn preview_import(_tenant: TenantContext, multipart: Multipart) -> Result<Json<Value>, AppError> {
        let upload = xlsx_io::extract_upload(multipart).await?;
        let preview = xlsx_io::parse(move || xlsx_io::preview(&upload.file, IMPORT_FIELDS, upload.sheet.as_deref())).await?;
        Ok(Json(serde_json::to_value(preview).unwrap()))
    }

    pub async fn import_workstations(
        tenant: TenantContext,
        actor: AuditActor,
        State(state): State<AppState>,
        multipart: Multipart,
    ) -> Result<Json<Value>, AppError> {
        let upload = xlsx_io::extract_upload(multipart).await?;
        let table = xlsx_io::parse(move || xlsx_io::read_mapped(&upload.file, IMPORT_FIELDS, upload.mapping.as_ref())).await?;

        let cap_by_name: HashMap<String, Uuid> = state
            .capability_repo
            .list_capabilities(&tenant.0)
            .await?
            .into_iter()
            .map(|c| (c.name.to_lowercase(), c.id))
            .collect();
        let shift_by_name: HashMap<String, Uuid> = state
            .shift_repo
            .list_shifts(&tenant.0)
            .await?
            .into_iter()
            .map(|s| (s.name.to_lowercase(), s.id))
            .collect();

        let mut result = ImportResult::default();

        for row in table.rows() {
            let row_num = row.number();
            let name = row.get("name");
            let priority_str = row.get("priority");
            let min_employees_str = row.get("min_employees");
            let max_employees_str = row.get("max_employees");
            let available_str = row.get("available");
            let active_shifts_str = row.get("active_shifts");
            let required_capabilities_str = row.get("required_capabilities");

            if name.is_empty() {
                result.push_error(row_num, "Missing required 'name'");
                continue;
            }

            let priority = if priority_str.is_empty() { "medium" } else { priority_str };
            if validation::max_chars("name", name, 255).is_err() {
                result.push_error(row_num, "'name' has at most 255 characters");
                continue;
            }
            if validation::priority(priority).is_err() {
                result.push_error(row_num, format!("Invalid 'priority' value: '{priority}' (low, medium or high)"));
                continue;
            }

            let min_employees: i16 = if min_employees_str.is_empty() {
                1
            } else {
                match min_employees_str.parse() {
                    Ok(v) if (0..=MAX_STAFF).contains(&v) => v,
                    _ => {
                        result.push_error(row_num, format!("Invalid 'min_employees' value: '{min_employees_str}'"));
                        continue;
                    }
                }
            };

            let max_employees: Option<i16> = if max_employees_str.is_empty() {
                None
            } else {
                match max_employees_str.parse() {
                    Ok(v) if v >= min_employees && v <= MAX_STAFF => Some(v),
                    _ => {
                        result.push_error(row_num, format!("Invalid 'max_employees' value: '{max_employees_str}'"));
                        continue;
                    }
                }
            };

            let available = if available_str.is_empty() {
                true
            } else {
                match available_str.to_lowercase().as_str() {
                    "true" | "yes" | "ja" | "1" => true,
                    "false" | "no" | "nein" | "0" => false,
                    _ => {
                        result.push_error(row_num, format!("Invalid 'available' value: '{available_str}'"));
                        continue;
                    }
                }
            };

            let mut warnings = Vec::new();
            let mut active_shift_ids = Vec::new();
            for shift_name in xlsx_io::split_names(active_shifts_str) {
                match shift_by_name.get(&shift_name.to_lowercase()) {
                    Some(id) => active_shift_ids.push(*id),
                    None => warnings.push(format!("shift '{shift_name}' not found")),
                }
            }

            let workstation = match state
                .workstation_repo
                .create_workstation(&tenant.0, name, available, active_shift_ids, priority, min_employees, max_employees)
                .await
            {
                Ok(w) => w,
                Err(AppError::Duplicate) => {
                    result.push_error(row_num, format!("Workstation '{name}' already exists"));
                    continue;
                }
                Err(_) => {
                    result.push_error(row_num, "Failed to create workstation");
                    continue;
                }
            };

            for cap_name in xlsx_io::split_names(required_capabilities_str) {
                match cap_by_name.get(&cap_name.to_lowercase()) {
                    Some(id) => {
                        let _ = state.workstation_repo.add_required_capability(&tenant.0, workstation.id, *id).await;
                    }
                    None => warnings.push(format!("capability '{cap_name}' not found")),
                }
            }

            result.created += 1;
            if !warnings.is_empty() {
                result.errors.push(xlsx_io::ImportRowError {
                    row: row_num,
                    message: warnings.join("; "),
                });
            }
        }

        audit_log::record(
            &state,
            &tenant.0,
            actor.0,
            "workstation.import",
            "workstation",
            None,
            Some(serde_json::json!({ "created": result.created, "skipped": result.skipped }).to_string()),
        )
        .await;

        Ok(Json(serde_json::to_value(result).unwrap()))
    }
}
