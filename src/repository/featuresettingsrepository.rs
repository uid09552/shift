use std::sync::Arc;
use async_trait::async_trait;
use diesel::prelude::*;

use crate::database::DbPool;
use crate::errors::AppError;
use crate::schema::feature_settings;
use crate::telemetry;

#[async_trait]
pub trait FeatureSettingsRepository {
    /// The keys switched off for the tenant; none when it never saved a choice.
    async fn get_disabled(&self, tenant_id: &str) -> Result<Vec<String>, AppError>;
    /// Replaces the tenant's switched-off keys; returns what is stored.
    async fn set_disabled(&self, tenant_id: &str, disabled: Vec<String>) -> Result<Vec<String>, AppError>;
}

#[derive(Clone)]
pub struct DieselFeatureSettingsRepository {
    pub pool: Arc<DbPool>,
}

#[async_trait]
impl FeatureSettingsRepository for DieselFeatureSettingsRepository {
    async fn get_disabled(&self, tenant_id: &str) -> Result<Vec<String>, AppError> {
        let tenant_id = tenant_id.to_string();
        let pool = Arc::clone(&self.pool);
        telemetry::db_blocking(move || {
            let mut conn = pool.get().map_err(|_| AppError::DbError)?;
            feature_settings::table
                .filter(feature_settings::tenant_id.eq(&tenant_id))
                .select(feature_settings::disabled_features)
                .first::<Vec<String>>(&mut conn)
                .optional()
                .map(|row| row.unwrap_or_default())
                .map_err(|_| AppError::DbError)
        })
        .await.map_err(|_| AppError::Internal)?
    }

    async fn set_disabled(&self, tenant_id: &str, disabled: Vec<String>) -> Result<Vec<String>, AppError> {
        let tenant_id = tenant_id.to_string();
        let pool = Arc::clone(&self.pool);
        telemetry::db_blocking(move || {
            let mut conn = pool.get().map_err(|_| AppError::DbError)?;
            diesel::insert_into(feature_settings::table)
                .values((feature_settings::tenant_id.eq(&tenant_id), feature_settings::disabled_features.eq(&disabled)))
                .on_conflict(feature_settings::tenant_id)
                .do_update()
                .set((feature_settings::disabled_features.eq(&disabled), feature_settings::updated_at.eq(diesel::dsl::now)))
                .returning(feature_settings::disabled_features)
                .get_result::<Vec<String>>(&mut conn)
                .map_err(|_| AppError::DbError)
        })
        .await.map_err(|_| AppError::Internal)?
    }
}
