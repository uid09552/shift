//! End-to-end tests for the feature toggles (`/feature-flags`): everyone reads, only
//! `shift-admin` writes, unknown keys are refused, and a tenant sees only its own.
//!
//! Same harness as `wish_window.rs`: the real router over HTTP against a real
//! database, tokens signed by a throwaway key. Without a database the tests print a
//! notice and pass. Each test uses its own tenant and deletes its rows afterwards.

mod common;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use diesel::prelude::*;
use diesel::r2d2::{ConnectionManager, Pool};
use serde_json::{json, Value};
use uuid::Uuid;

use common::TestKeys;
use shift::database::DbPool;
use shift::repository::AppState;
use shift::schema::{audit_logs, feature_settings};

const DEFAULT_DATABASE_URL: &str = "postgresql://postgres:postgres@localhost:5432/shift";

struct TestApp {
    base_url: String,
    tenant: String,
    keys: TestKeys,
    pool: DbPool,
}

impl TestApp {
    async fn spawn() -> Option<Self> {
        let url = std::env::var("DATABASE_URL").unwrap_or_else(|_| DEFAULT_DATABASE_URL.to_string());
        let manager = ConnectionManager::<PgConnection>::new(url);
        let pool: DbPool = match Pool::builder().max_size(4).connection_timeout(Duration::from_secs(2)).build(manager) {
            Ok(pool) => pool,
            Err(e) => {
                eprintln!("skipping feature-flag tests: no database ({e})");
                return None;
            }
        };
        shift::database::run_migrations(&pool).expect("migrations");

        let keys = TestKeys::serve().await;
        let mut state = AppState::new(Arc::new(pool.clone()));
        state.token_verifier = Some(keys.verifier());
        let app = shift::server::create_router(state);
        let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))).await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Some(Self { base_url: format!("http://{addr}/api/v1"), tenant: format!("test-features-{}", Uuid::new_v4()), keys, pool })
    }

    fn token(&self, roles: &[&str]) -> String {
        self.token_for(&self.tenant, roles)
    }

    fn token_for(&self, tenant: &str, roles: &[&str]) -> String {
        self.keys.sign(json!({
            "tenant": [tenant],
            "realm_access": { "roles": roles },
            "email": "user@test.invalid",
            "preferred_username": "user@test.invalid",
        }))
    }

    async fn get(&self, token: &str) -> (u16, Value) {
        self.send(reqwest::Client::new().get(format!("{}/feature-flags", self.base_url)), token).await
    }

    async fn put(&self, token: &str, disabled: Value) -> (u16, Value) {
        self.send(reqwest::Client::new().put(format!("{}/feature-flags", self.base_url)).json(&json!({ "disabled": disabled })), token).await
    }

    async fn send(&self, request: reqwest::RequestBuilder, token: &str) -> (u16, Value) {
        let response = request.header("x-access-token", token).send().await.expect("request");
        let status = response.status().as_u16();
        let body = response.text().await.unwrap_or_default();
        (status, serde_json::from_str(&body).unwrap_or(Value::Null))
    }

    fn cleanup(&self, extra_tenants: &[&str]) {
        let mut conn = self.pool.get().expect("connection");
        for tenant in std::iter::once(self.tenant.as_str()).chain(extra_tenants.iter().copied()) {
            let _ = diesel::delete(feature_settings::table.filter(feature_settings::tenant_id.eq(tenant))).execute(&mut conn);
            let _ = diesel::delete(audit_logs::table.filter(audit_logs::tenant_id.eq(tenant))).execute(&mut conn);
        }
    }
}

macro_rules! app {
    () => {
        match TestApp::spawn().await {
            Some(app) => app,
            None => return,
        }
    };
}

fn disabled(body: &Value) -> Vec<String> {
    body["disabled"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn everything_is_on_until_an_admin_saves() {
    let app = app!();
    let (status, body) = app.get(&app.token(&["shift-viewer"])).await;
    assert_eq!(status, 200);
    assert!(disabled(&body).is_empty());
    assert!(body["available"].as_array().unwrap().iter().any(|k| k == "leave"));
    app.cleanup(&[]);
}

#[tokio::test]
async fn an_admin_switches_modules_off_and_everyone_sees_it() {
    let app = app!();
    let (status, body) = app.put(&app.token(&["shift-admin"]), json!(["fairness", "leave", "leave"])).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(disabled(&body), vec!["leave", "fairness"]);

    let (_, seen) = app.get(&app.token(&["shift-viewer"])).await;
    assert_eq!(disabled(&seen), vec!["leave", "fairness"]);

    // saving again replaces the list; an empty one switches everything back on
    let (status, body) = app.put(&app.token(&["shift-admin"]), json!([])).await;
    assert_eq!(status, 200);
    assert!(disabled(&body).is_empty());
    app.cleanup(&[]);
}

#[tokio::test]
async fn only_an_admin_may_change_them() {
    let app = app!();
    for role in ["shift-planner", "shift-viewer"] {
        let (status, _) = app.put(&app.token(&[role]), json!(["leave"])).await;
        assert_eq!(status, 403, "{role}");
    }
    let (_, body) = app.get(&app.token(&["shift-admin"])).await;
    assert!(disabled(&body).is_empty());
    app.cleanup(&[]);
}

#[tokio::test]
async fn an_unknown_key_is_refused_and_nothing_is_stored() {
    let app = app!();
    let (status, _) = app.put(&app.token(&["shift-admin"]), json!(["leave", "teleport"])).await;
    assert_eq!(status, 400);
    let (_, body) = app.get(&app.token(&["shift-admin"])).await;
    assert!(disabled(&body).is_empty());
    app.cleanup(&[]);
}

#[tokio::test]
async fn a_tenant_sees_only_its_own_switches() {
    let app = app!();
    let other = format!("test-features-{}", Uuid::new_v4());
    let (status, _) = app.put(&app.token(&["shift-admin"]), json!(["analytics"])).await;
    assert_eq!(status, 200);
    let (_, body) = app.get(&app.token_for(&other, &["shift-admin"])).await;
    assert!(disabled(&body).is_empty());
    app.cleanup(&[other.as_str()]);
}

#[tokio::test]
async fn a_save_is_audited() {
    let app = app!();
    let (status, _) = app.put(&app.token(&["shift-admin"]), json!(["forecast"])).await;
    assert_eq!(status, 200);
    let mut conn = app.pool.get().unwrap();
    let count: i64 = audit_logs::table
        .filter(audit_logs::tenant_id.eq(&app.tenant))
        .filter(audit_logs::action.eq("feature_settings.update"))
        .count()
        .get_result(&mut conn)
        .unwrap();
    drop(conn);
    assert_eq!(count, 1);
    app.cleanup(&[]);
}
