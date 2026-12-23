//! Who may read the planner area, and what a delete of nothing answers.
//!
//! Needs PostgreSQL (`DATABASE_URL`, or the development default); without one
//! the tests print a notice and pass, matching `wish_window.rs`.

mod common;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use base64::{engine::general_purpose, Engine as _};
use diesel::prelude::*;
use diesel::r2d2::{ConnectionManager, Pool};
use serde_json::{json, Value};
use uuid::Uuid;

use common::TestKeys;
use shift::database::DbPool;
use shift::repository::AppState;
use shift::schema::{audit_logs, workstations};

const DEFAULT_DATABASE_URL: &str = "postgresql://postgres:postgres@localhost:5432/shift";

struct TestApp {
    base_url: String,
    tenant: String,
    pool: DbPool,
    keys: TestKeys,
}

impl TestApp {
    async fn spawn() -> Option<Self> {
        let url = std::env::var("DATABASE_URL").unwrap_or_else(|_| DEFAULT_DATABASE_URL.to_string());
        let manager = ConnectionManager::<PgConnection>::new(url);
        let pool: DbPool = match Pool::builder()
            .max_size(4)
            .connection_timeout(Duration::from_secs(2))
            .build(manager)
        {
            Ok(pool) => pool,
            Err(e) => {
                eprintln!("skipping access rule tests: no database ({e})");
                return None;
            }
        };
        shift::database::run_migrations(&pool).expect("migrations");

        let keys = TestKeys::serve().await;
        let mut state = AppState::new(Arc::new(pool.clone()));
        state.token_verifier = Some(keys.verifier());
        let app = shift::server::create_router(state);
        let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        Some(Self {
            base_url: format!("http://{addr}/api/v1"),
            tenant: format!("test-access-{}", Uuid::new_v4()),
            pool,
            keys,
        })
    }

    fn token_for(&self, role: &str) -> String {
        self.token_as(role, "reader")
    }

    fn token_as(&self, role: &str, username: &str) -> String {
        self.keys.sign(json!({
            "tenant": [self.tenant],
            "realm_access": { "roles": [role] },
            "preferred_username": username,
        }))
    }

    /// `actor` is the token's username, which is where the audit log takes its
    /// "who" from. The `X-Userinfo` header sent along names somebody else and
    /// must not count.
    async fn request(&self, method: reqwest::Method, path: &str, actor: &str, body: Option<Value>) -> (u16, Value) {
        let userinfo = general_purpose::STANDARD.encode(json!({ "preferred_username": "head-admin" }).to_string());
        let mut request = reqwest::Client::new()
            .request(method, format!("{}{}", self.base_url, path))
            .header("x-access-token", self.token_as("shift-planner", actor))
            .header("x-userinfo", userinfo);
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.expect("request");
        let status = response.status().as_u16();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    async fn get(&self, path: &str) -> Value {
        let (status, body) = self.request(reqwest::Method::GET, path, "reader", None).await;
        assert_eq!(status, 200, "GET {path}: {body}");
        body
    }

    async fn create_workstation(&self, name: &str, actor: &str) -> String {
        let (status, body) = self
            .request(
                reqwest::Method::POST,
                "/workstations",
                actor,
                Some(json!({ "name": name, "available": true, "active_shift_ids": [] })),
            )
            .await;
        assert_eq!(status, 200, "body: {body}");
        body["id"].as_str().expect("workstation id").to_string()
    }

    fn cleanup(&self) {
        let mut conn = self.pool.get().expect("connection");
        let _ = diesel::delete(audit_logs::table)
            .filter(audit_logs::tenant_id.eq(&self.tenant))
            .execute(&mut conn);
        let _ = diesel::delete(workstations::table)
            .filter(workstations::tenant_id.eq(&self.tenant))
            .execute(&mut conn);
    }
}

/// Proposals are unpublished and name everyone's shifts.
#[tokio::test]
async fn only_planners_and_admins_read_the_planner_area() {
    let Some(app) = TestApp::spawn().await else { return };
    let id = Uuid::new_v4();
    let paths = [
        "/planner/tasks".to_string(),
        format!("/planner/tasks/{id}"),
        format!("/planner/plan/{id}/status"),
        "/planner/optimized-shifts".to_string(),
        "/planner/optimized-shifts?latest=true".to_string(),
        format!("/planner/optimized-shifts/{id}"),
    ];
    for path in &paths {
        for (role, allowed) in [("shift-viewer", false), ("shift-planner", true), ("shift-admin", true)] {
            let response = reqwest::Client::new()
                .get(format!("{}{path}", app.base_url))
                .header("x-access-token", app.token_for(role))
                .send()
                .await
                .expect("request");
            assert_eq!(response.status().as_u16() != 403, allowed, "{role} {path}");
        }
    }
}

#[tokio::test]
async fn deleting_nothing_is_not_found_and_leaves_no_audit_entry() {
    let Some(app) = TestApp::spawn().await else { return };
    let missing = Uuid::new_v4();
    for path in [
        format!("/capabilities/{missing}"),
        format!("/employees/{missing}"),
        format!("/shifts/{missing}"),
        format!("/shifts/{missing}/weekday-times/0"),
        format!("/workstations/{missing}"),
        format!("/planner/tasks/{missing}"),
        format!("/planner/optimized-shifts/{missing}"),
    ] {
        let (status, body) = app.request(reqwest::Method::DELETE, &path, "ben", None).await;
        assert_eq!(status, 404, "{path}: {body}");
    }
    let (_, log) = app.request(reqwest::Method::GET, "/audit-logs", "ben", None).await;
    assert_eq!(log["total"], 0, "{log}");

    // Someone else's workstation is just as absent, and stays.
    let theirs = app.create_workstation("ICU", "anna").await;
    let token = app.keys.sign(json!({
        "tenant": [format!("{}-other", app.tenant)],
        "realm_access": { "roles": ["shift-admin"] },
        "preferred_username": "eve",
    }));
    let status = reqwest::Client::new()
        .delete(format!("{}/workstations/{theirs}", app.base_url))
        .header("x-access-token", token)
        .send()
        .await
        .expect("request")
        .status()
        .as_u16();
    assert_eq!(status, 404);
    let (status, _) = app.request(reqwest::Method::GET, &format!("/workstations/{theirs}"), "anna", None).await;
    assert_eq!(status, 200);

    app.cleanup();
}
