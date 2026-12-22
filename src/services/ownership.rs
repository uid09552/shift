//! Ids that arrive in a request are checked against the caller's tenant before
//! anything is written with them: the foreign keys only know that a row exists,
//! not whose it is. Another tenant's id is answered like one that does not exist.

use std::collections::HashSet;

use uuid::Uuid;

use crate::errors::AppError;
use crate::repository::domain::{CapabilityRepository, EmployeeRepository, ShiftRepository, WorkstationRepository};
use crate::repository::AppState;

fn unknown(kind: &str) -> AppError {
    AppError::Validation(format!("No such {kind}"))
}

/// The employee named in the path: 404 when it is not this tenant's.
pub async fn employee_in_path(state: &AppState, tenant: &str, id: Uuid) -> Result<(), AppError> {
    state.employee_repo.get_employee(tenant, id).await?.map(|_| ()).ok_or(AppError::NotFound)
}

pub async fn employee(state: &AppState, tenant: &str, id: Uuid) -> Result<(), AppError> {
    state.employee_repo.get_employee(tenant, id).await?.map(|_| ()).ok_or_else(|| unknown("employee"))
}

pub async fn shift(state: &AppState, tenant: &str, id: Option<Uuid>) -> Result<(), AppError> {
    match id {
        Some(id) => state.shift_repo.get_shift(tenant, id).await?.map(|_| ()).ok_or_else(|| unknown("shift")),
        None => Ok(()),
    }
}

pub async fn workstation(state: &AppState, tenant: &str, id: Option<Uuid>) -> Result<(), AppError> {
    match id {
        Some(id) => state
            .workstation_repo
            .get_workstation(tenant, id)
            .await
            .map_err(|_| AppError::Internal)?
            .map(|_| ())
            .ok_or_else(|| unknown("workstation")),
        None => Ok(()),
    }
}

pub async fn capability(state: &AppState, tenant: &str, id: Uuid) -> Result<(), AppError> {
    state.capability_repo.get_capability(tenant, id).await?.map(|_| ()).ok_or_else(|| unknown("capability"))
}

/// Every employee, shift and workstation of a batch of roster entries, with one
/// read per kind.
pub async fn roster(
    state: &AppState,
    tenant: &str,
    employees: Vec<Uuid>,
    shifts: Vec<Uuid>,
    workstations: Vec<Uuid>,
) -> Result<(), AppError> {
    let asked: HashSet<Uuid> = employees.into_iter().collect();
    let ids: Vec<Uuid> = asked.iter().copied().collect();
    if state.employee_repo.list_employees_by_ids(tenant, &ids).await?.len() != asked.len() {
        return Err(unknown("employee"));
    }
    let known: HashSet<Uuid> = state.shift_repo.list_shifts(tenant).await?.into_iter().map(|s| s.id).collect();
    if shifts.into_iter().any(|id| !known.contains(&id)) {
        return Err(unknown("shift"));
    }
    let mut seen = HashSet::new();
    for id in workstations {
        if seen.insert(id) {
            workstation(state, tenant, Some(id)).await?;
        }
    }
    Ok(())
}
