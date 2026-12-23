use axum::{
    extract::{Multipart, Path, Query, State},
    response::Response,
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use uuid::Uuid;
use crate::services::ownership;
use crate::errors::AppError;
use crate::validation;
use crate::repository::AppState;
use crate::repository::domain::{
    effective_weekly_hours, CapabilityRepository, Employee, EmployeeRepository, PlannerSettingsRepository,
    ShiftRepository,
};
use crate::services::audit_log::{self, AuditActor};
use crate::services::tenant::TenantContext;
use crate::services::xlsx_io::{self, ImportField, ImportResult};

#[derive(Deserialize)]
pub struct PaginationQuery {
    pub limit: Option<i32>,
    pub offset: Option<i32>,
}

#[derive(Serialize)]
pub struct PaginatedResponse<T: Serialize> {
    pub data: Vec<T>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Deserialize)]
pub struct AddCapabilityRequest {
    pub capability_id: Uuid,
    /// Its last valid day, for a capability that lapses (a certificate).
    #[serde(default)]
    pub valid_until: Option<chrono::NaiveDate>,
}

#[derive(Deserialize)]
pub struct CapabilityExpiryBody {
    /// The last valid day; null clears it.
    pub valid_until: Option<chrono::NaiveDate>,
}

#[derive(Deserialize)]
pub struct ExpiriesQuery {
    /// How far ahead to look, in days (default 60, at most 366). Lapsed ones are always included.
    pub within_days: Option<i64>,
}

pub struct EmployeeService;

/// The template's hours column, and the names it had before hours became weekly
/// (normalised, as `xlsx_io::normalize` writes them).
const HOURS_COLUMN: &str = "weekly_working_hours";
const OLD_HOURS_COLUMNS: [&str; 2] = ["maxworkinghours", "monthlyworkinghours"];

/// The columns of the employee import and its template, in template order.
/// `name` takes no "title": on a staff list that is usually an academic title.
pub const IMPORT_FIELDS: &[ImportField] = &[
    ImportField { key: "name", required: true, aliases: &["mitarbeiter", "mitarbeiterin", "employee", "fullname"] },
    ImportField { key: "email", required: true, aliases: &["mail", "emailadresse"] },
    ImportField {
        key: HOURS_COLUMN,
        required: false,
        aliases: &["weeklyhours", "wochenstunden", "stundenprowoche", "hours"],
    },
    ImportField { key: "capabilities", required: false, aliases: &["skills", "faehigkeiten", "qualifikationen"] },
    ImportField { key: "available_shifts", required: false, aliases: &["shifts", "schichten"] },
];

/// A header from an outdated template, whose hours were monthly: importing its
/// numbers as weekly hours would quietly quadruple everyone's target.
fn refuse_old_hours_column<'a>(headers: impl IntoIterator<Item = &'a String>) -> Result<(), AppError> {
    match headers.into_iter().find(|h| OLD_HOURS_COLUMNS.contains(&xlsx_io::normalize(h).as_str())) {
        Some(old) => Err(AppError::Validation(format!(
            "Column '{old}' is from an old template: hours are now per week. Download the current template and fill in '{HOURS_COLUMN}' (empty = the default)"
        ))),
        None => Ok(()),
    }
}

/// Most hours a week can hold.
const MAX_WEEKLY_HOURS: f64 = 168.0;

/// The tenant's default weekly hours, for everyone without their own.
async fn default_weekly_hours(state: &AppState, tenant: &TenantContext) -> Result<f64, AppError> {
    Ok(state
        .planner_settings_repo
        .get_or_create_planner_settings(&tenant.0)
        .await?
        .default_weekly_working_hours)
}

/// An employee as the API returns it: their own `weekly_working_hours` (null when
/// following the default) and the `effective_weekly_working_hours` they are held to.
fn employee_json(employee: &Employee, default_weekly: f64) -> Value {
    let mut value = serde_json::to_value(employee).unwrap();
    value["effective_weekly_working_hours"] =
        serde_json::json!(effective_weekly_hours(employee.weekly_working_hours, default_weekly));
    value
}

/// `weekly_working_hours` from a request body: `None` when the key is absent,
/// `Some(None)` for `null` (follow the default), `Some(Some(h))` for an own value.
/// A body still using `monthly_working_hours` is refused rather than half-applied.
fn weekly_hours_from_body(body: &Value) -> Result<Option<Option<f64>>, AppError> {
    if body.get("monthly_working_hours").is_some() {
        return Err(AppError::Validation(
            "'monthly_working_hours' is no longer supported; send 'weekly_working_hours' (hours per week, or null for the default)".into(),
        ));
    }
    match body.get(HOURS_COLUMN) {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(v) => {
            let hours = v
                .as_f64()
                .ok_or_else(|| AppError::Validation("'weekly_working_hours' must be a number or null".into()))?;
            validate_weekly_hours(hours)?;
            Ok(Some(Some(hours)))
        }
    }
}

fn validate_weekly_hours(hours: f64) -> Result<(), AppError> {
    if (0.0..=MAX_WEEKLY_HOURS).contains(&hours) {
        Ok(())
    } else {
        Err(AppError::Validation(format!(
            "'weekly_working_hours' must be between 0 and {MAX_WEEKLY_HOURS}"
        )))
    }
}

impl EmployeeService {
    pub async fn list_employees(
        tenant: TenantContext,
        Query(q): Query<PaginationQuery>,
        State(state): State<AppState>,
    ) -> Result<Json<Value>, AppError> {
        let limit = q.limit.map(|l| l as i64).or(Some(50));
        let offset = q.offset.map(|o| o as i64);

        // Retrieve paginated list of employees from repository
        let employees = state
            .employee_repo
            .list_employees(&tenant.0, limit, offset)
            .await?;

        // Get total count for pagination metadata
        let total = state
            .employee_repo
            .count_employees(&tenant.0)
            .await?;

        let default_weekly = default_weekly_hours(&state, &tenant).await?;
        let response = PaginatedResponse {
            data: employees.iter().map(|e| employee_json(e, default_weekly)).collect::<Vec<_>>(),
            total,
            limit: limit.unwrap_or(50),
            offset: offset.unwrap_or(0),
        };
        Ok(Json(serde_json::to_value(response).unwrap()))
    }

    pub async fn create_employee(
        tenant: TenantContext,
        actor: AuditActor,
        State(state): State<AppState>,
        Json(body): Json<Value>,
    ) -> Result<Json<Value>, AppError> {
        let name = body
            .get("name")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AppError::Validation("Missing 'name'".into()))?;

        let email = body
            .get("email")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AppError::Validation("Missing 'email'".into()))?;
        validation::max_chars("name", name, 255)?;
        validation::email(email)?;

        let weekly_working_hours = weekly_hours_from_body(&body)?.flatten();

        let employee = state
            .employee_repo
            .create_employee(&tenant.0, name, email, weekly_working_hours)
            .await?;

        audit_log::record(&state, &tenant.0, actor.0, "employee.create", "employee", Some(employee.id.to_string()), Some(body.to_string())).await;

        let default_weekly = default_weekly_hours(&state, &tenant).await?;
        Ok(Json(employee_json(&employee, default_weekly)))
    }

    pub async fn get_employee_by_id(
        tenant: TenantContext,
        Path(employee_id): Path<Uuid>,
        State(state): State<AppState>,
    ) -> Result<Json<Value>, AppError> {
        let employee = state
            .employee_repo
            .get_employee(&tenant.0, employee_id)
            .await?
            .ok_or(AppError::NotFound)?;
        let default_weekly = default_weekly_hours(&state, &tenant).await?;
        Ok(Json(employee_json(&employee, default_weekly)))
    }

    pub async fn update_employee(
        tenant: TenantContext,
        actor: AuditActor,
        Path(employee_id): Path<Uuid>,
        State(state): State<AppState>,
        Json(body): Json<Value>,
    ) -> Result<Json<Value>, AppError> {
        // Extract optional fields from request body
        let name_opt = body.get("name").and_then(|v| v.as_str());
        let email_opt = body.get("email").and_then(|v| v.as_str());
        let weekly_working_hours_opt = weekly_hours_from_body(&body)?;
        if let Some(name) = name_opt {
            validation::max_chars("name", name, 255)?;
        }
        if let Some(email) = email_opt {
            validation::email(email)?;
        }

        // Retrieve existing employee
        let existing = state
            .employee_repo
            .get_employee(&tenant.0, employee_id)
            .await?;

        match existing {
            Some(mut employee) => {
                // Update mutable fields if provided
                if let Some(name) = name_opt {
                    employee.name = name.to_string();
                }
                if let Some(email) = email_opt {
                    employee.email = email.to_string();
                }
                // Absent: unchanged. null: back to the tenant default.
                if let Some(weekly_working_hours) = weekly_working_hours_opt {
                    employee.weekly_working_hours = weekly_working_hours;
                }

                // Persist changes via repository
                state
                    .employee_repo
                    .update_employee(&tenant.0, employee.clone())
                    .await?;

                audit_log::record(&state, &tenant.0, actor.0, "employee.update", "employee", Some(employee_id.to_string()), Some(body.to_string())).await;

                let default_weekly = default_weekly_hours(&state, &tenant).await?;
                Ok(Json(employee_json(&employee, default_weekly)))
            }
            None => Err(AppError::NotFound),
        }
    }

    pub async fn get_employee_by_email(
        tenant: TenantContext,
        Path(email): Path<String>,
        State(state): State<AppState>,
    ) -> Result<Json<Value>, AppError> {
        // Retrieve employee by email using repository
        let employee_opt = state
            .employee_repo
            .get_employee_by_email(&tenant.0, &email)
            .await?;
        match employee_opt {
            Some(employee) => {
                let default_weekly = default_weekly_hours(&state, &tenant).await?;
                Ok(Json(employee_json(&employee, default_weekly)))
            }
            None => Err(AppError::NotFound),
        }
    }

    pub async fn get_employee_capabilities(
        tenant: TenantContext,
        Path(employee_id): Path<Uuid>,
        State(state): State<AppState>,
    ) -> Result<Json<Value>, AppError> {
        let capabilities = state
            .employee_repo
            .get_employee_capabilities(&tenant.0, employee_id)
            .await?;

        Ok(Json(serde_json::to_value(capabilities).unwrap()))
    }

    pub async fn add_employee_capability(
        tenant: TenantContext,
        Path(employee_id): Path<Uuid>,
        State(state): State<AppState>,
        Json(body): Json<AddCapabilityRequest>,
    ) -> Result<Json<Value>, AppError> {
        // Both must be this tenant's: the foreign keys only know the ids.
        if state.employee_repo.get_employee(&tenant.0, employee_id).await?.is_none() {
            return Err(AppError::NotFound);
        }
        if state.capability_repo.get_capability(&tenant.0, body.capability_id).await?.is_none() {
            return Err(AppError::Validation("No such capability".into()));
        }
        state
            .employee_repo
            .add_employee_capability(&tenant.0, employee_id, body.capability_id)
            .await?;
        if body.valid_until.is_some() {
            let _ = state
                .employee_repo
                .set_capability_valid_until(&tenant.0, employee_id, body.capability_id, body.valid_until)
                .await;
        }

        Ok(Json(serde_json::json!({ "message": "Capability added successfully" })))
    }

    /// PUT /employees/:id/capabilities/:capability_id — `{valid_until}`: the last
    /// day a capability the employee holds is valid (null: it does not lapse).
    /// After it the solver, the plan check and open shifts no longer count it.
    pub async fn set_capability_expiry(
        tenant: TenantContext,
        actor: AuditActor,
        Path((employee_id, capability_id)): Path<(Uuid, Uuid)>,
        State(state): State<AppState>,
        Json(body): Json<CapabilityExpiryBody>,
    ) -> Result<Json<Value>, AppError> {
        if !state
            .employee_repo
            .set_capability_valid_until(&tenant.0, employee_id, capability_id, body.valid_until)
            .await?
        {
            return Err(AppError::NotFound);
        }
        audit_log::record(
            &state,
            &tenant.0,
            actor.0,
            "employee.capability_expiry",
            "employee",
            Some(employee_id.to_string()),
            Some(serde_json::json!({ "capability_id": capability_id, "valid_until": body.valid_until }).to_string()),
        )
        .await;
        Ok(Json(serde_json::json!({ "employee_id": employee_id, "capability_id": capability_id, "valid_until": body.valid_until })))
    }

    /// GET /capability-expiries?within_days=60 — capabilities that have lapsed
    /// or lapse within the next days, soonest first. Planners and admins only.
    pub async fn list_capability_expiries(
        tenant: TenantContext,
        roles: crate::services::tenant::RoleContext,
        Query(q): Query<ExpiriesQuery>,
        State(state): State<AppState>,
    ) -> Result<Json<Value>, AppError> {
        crate::services::shift_swap::ensure_planner(&roles)?;
        let days = q.within_days.unwrap_or(60).clamp(0, 366);
        let today = crate::services::roster_guard::today();
        let rows = state
            .employee_repo
            .list_capability_expiries(&tenant.0, today + chrono::Duration::days(days))
            .await?;
        let out: Vec<Value> = rows
            .into_iter()
            .map(|r| {
                let days_left = (r.valid_until - today).num_days();
                let mut v = serde_json::to_value(&r).unwrap();
                v["expired"] = Value::Bool(days_left < 0);
                v["days_left"] = Value::from(days_left);
                v
            })
            .collect();
        Ok(Json(Value::Array(out)))
    }

    pub async fn get_employee_available_shifts(
        tenant: TenantContext,
        Path(employee_id): Path<Uuid>,
        State(state): State<AppState>,
    ) -> Result<Json<Value>, AppError> {
        let shifts = state
            .employee_repo
            .get_employee_available_shifts(&tenant.0, employee_id)
            .await?;
        Ok(Json(serde_json::to_value(shifts).unwrap()))
    }

    pub async fn add_employee_available_shift(
        tenant: TenantContext,
        Path(employee_id): Path<Uuid>,
        State(state): State<AppState>,
        Json(body): Json<Value>,
    ) -> Result<Json<Value>, AppError> {
        let shift_id = body
            .get("shift_id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AppError::Validation("Missing 'shift_id'".into()))?
            .parse::<Uuid>()
            .map_err(|_| AppError::Validation("Invalid 'shift_id' UUID".into()))?;

        ownership::employee_in_path(&state, &tenant.0, employee_id).await?;
        ownership::shift(&state, &tenant.0, Some(shift_id)).await?;

        state
            .employee_repo
            .add_employee_available_shift(&tenant.0, employee_id, shift_id)
            .await?;

        Ok(Json(serde_json::json!({ "message": "Available shift added successfully" })))
    }

    pub async fn delete_employee(
        tenant: TenantContext,
        actor: AuditActor,
        Path(employee_id): Path<Uuid>,
        State(state): State<AppState>,
    ) -> Result<Json<Value>, AppError> {
        let name = state.employee_repo.get_employee(&tenant.0, employee_id).await.ok().flatten().map(|x| x.name);
        state
            .employee_repo
            .delete_employee(&tenant.0, employee_id)
            .await?;
        audit_log::record(&state, &tenant.0, actor.0, "employee.delete", "employee", Some(employee_id.to_string()), audit_log::deleted_name(name)).await;
        Ok(Json(serde_json::json!({ "message": "Employee deleted successfully" })))
    }

    pub async fn download_template(_tenant: TenantContext) -> Result<Response, AppError> {
        let bytes = xlsx_io::template_for(IMPORT_FIELDS)?;
        Ok(xlsx_io::xlsx_download_response(bytes, "employees_template.xlsx"))
    }

    /// POST /employees/import/preview — how an upload would be read, nothing written.
    pub async fn preview_import(_tenant: TenantContext, multipart: Multipart) -> Result<Json<Value>, AppError> {
        let upload = xlsx_io::extract_upload(multipart).await?;
        let preview = xlsx_io::parse(move || xlsx_io::preview(&upload.file, IMPORT_FIELDS, upload.sheet.as_deref())).await?;
        // Nothing the dialog offers can make an old monthly column usable.
        refuse_old_hours_column(preview.columns.iter().map(|c| &c.header))?;
        Ok(Json(serde_json::to_value(preview).unwrap()))
    }

    pub async fn import_employees(
        tenant: TenantContext,
        actor: AuditActor,
        State(state): State<AppState>,
        multipart: Multipart,
    ) -> Result<Json<Value>, AppError> {
        let upload = xlsx_io::extract_upload(multipart).await?;
        let table = xlsx_io::parse(move || xlsx_io::read_mapped(&upload.file, IMPORT_FIELDS, upload.mapping.as_ref())).await?;
        // Wherever it sits, and whatever the user assigned.
        refuse_old_hours_column(&table.headers)?;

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
            let email = row.get("email");
            let hours_str = row.get(HOURS_COLUMN);
            let capabilities_str = row.get("capabilities");
            let shifts_str = row.get("available_shifts");

            if name.is_empty() || email.is_empty() {
                result.push_error(row_num, "Missing required 'name' or 'email'");
                continue;
            }

            if validation::max_chars("name", name, 255).is_err() {
                result.push_error(row_num, "'name' has at most 255 characters");
                continue;
            }
            if validation::email(email).is_err() {
                result.push_error(row_num, format!("Invalid 'email' value: '{email}'"));
                continue;
            }

            // Empty: the employee follows the tenant default.
            let weekly_working_hours: Option<f64> = if hours_str.is_empty() {
                None
            } else {
                match hours_str.parse::<f64>().ok().filter(|h| validate_weekly_hours(*h).is_ok()) {
                    Some(v) => Some(v),
                    None => {
                        result.push_error(row_num, format!("Invalid '{HOURS_COLUMN}' value: '{hours_str}' (0–{MAX_WEEKLY_HOURS}, or empty for the default)"));
                        continue;
                    }
                }
            };

            let employee = match state
                .employee_repo
                .create_employee(&tenant.0, name, email, weekly_working_hours)
                .await
            {
                Ok(e) => e,
                Err(AppError::Duplicate) => {
                    result.push_error(row_num, format!("Employee with email '{email}' already exists"));
                    continue;
                }
                Err(_) => {
                    result.push_error(row_num, "Failed to create employee");
                    continue;
                }
            };

            let mut warnings = Vec::new();
            for cap_name in xlsx_io::split_names(capabilities_str) {
                match cap_by_name.get(&cap_name.to_lowercase()) {
                    Some(id) => {
                        let _ = state.employee_repo.add_employee_capability(&tenant.0, employee.id, *id).await;
                    }
                    None => warnings.push(format!("capability '{cap_name}' not found")),
                }
            }
            for shift_name in xlsx_io::split_names(shifts_str) {
                match shift_by_name.get(&shift_name.to_lowercase()) {
                    Some(id) => {
                        let _ = state.employee_repo.add_employee_available_shift(&tenant.0, employee.id, *id).await;
                    }
                    None => warnings.push(format!("shift '{shift_name}' not found")),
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
            "employee.import",
            "employee",
            None,
            Some(serde_json::json!({ "created": result.created, "skipped": result.skipped }).to_string()),
        )
        .await;

        Ok(Json(serde_json::to_value(result).unwrap()))
    }
}
