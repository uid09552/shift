//! A planner of one organization names the records of another. Every write that
//! takes an id refuses it, and nothing is stored.
//!
//! Needs PostgreSQL, like the other integration tests; without one it passes
//! with a notice.

mod common;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use diesel::prelude::*;
use diesel::r2d2::{ConnectionManager, Pool};
use diesel::sql_types::{BigInt, Text};
use reqwest::Method;
use serde_json::{json, Value};
use uuid::Uuid;

use common::TestKeys;
use shift::database::DbPool;
use shift::repository::AppState;

const DEFAULT_DATABASE_URL: &str = "postgresql://postgres:postgres@localhost:5432/shift";

struct App {
    base: String,
    pool: DbPool,
    keys: TestKeys,
}

impl App {
    async fn spawn() -> Option<Self> {
        let url = std::env::var("DATABASE_URL").unwrap_or_else(|_| DEFAULT_DATABASE_URL.to_string());
        let manager = ConnectionManager::<PgConnection>::new(url);
        let pool: DbPool = match Pool::builder().max_size(4).connection_timeout(Duration::from_secs(2)).build(manager) {
            Ok(pool) => pool,
            Err(e) => {
                eprintln!("skipping tenant isolation tests: no database ({e})");
                return None;
            }
        };
        shift::database::run_migrations(&pool).expect("migrations");
        let keys = TestKeys::serve().await;
        let mut state = AppState::new(Arc::new(pool.clone()));
        state.token_verifier = Some(keys.verifier());
        let router = shift::server::create_router(state);
        let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))).await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        Some(Self { base: format!("http://{addr}/api/v1"), pool, keys })
    }

    async fn send(&self, tenant: &str, method: Method, path: &str, body: Value) -> (u16, Value) {
        let token = self.keys.sign(json!({ "tenant": [tenant], "realm_access": { "roles": ["shift-planner"] } }));
        let response = reqwest::Client::new()
            .request(method, format!("{}{path}", self.base))
            .header("x-access-token", token)
            .json(&body)
            .send()
            .await
            .expect("request");
        let status = response.status().as_u16();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    /// Creates a record and returns its id.
    async fn create(&self, tenant: &str, path: &str, body: Value) -> String {
        let (status, body) = self.send(tenant, Method::POST, path, body).await;
        assert_eq!(status, 200, "POST {path}: {body}");
        body["id"].as_str().expect("id").to_string()
    }

    fn cleanup(&self, tenants: &[&str]) {
        let mut conn = self.pool.get().expect("connection");
        for tenant in tenants {
            // Children first: the foreign keys restrict.
            for table in ["confirmed_shift_plans", "audit_logs", "shifts", "workstations", "capabilities", "employees"] {
                let _ = diesel::sql_query(format!("DELETE FROM {table} WHERE tenant_id = $1"))
                    .bind::<Text, _>(tenant)
                    .execute(&mut conn);
            }
        }
    }

    /// Rows of `tenant` in the tables a stray write would land in.
    fn rows(&self, tenant: &str) -> i64 {
        #[derive(QueryableByName)]
        struct Count {
            #[diesel(sql_type = BigInt)]
            n: i64,
        }
        let mut conn = self.pool.get().expect("connection");
        [
            "unavailabilities",
            "confirmed_shift_plans",
            "employee_available_shifts",
            "workstation_required_capabilities",
            "employee_shift_assignments",
            "shift_wishes",
            "shift_weekday_times",
        ]
        .iter()
        .map(|table| {
            diesel::sql_query(format!("SELECT count(*) AS n FROM {table} WHERE tenant_id = $1"))
                .bind::<Text, _>(tenant)
                .get_result::<Count>(&mut conn)
                .unwrap_or_else(|e| panic!("{table}: {e}"))
                .n
        })
        .sum()
    }
}

#[tokio::test]
async fn another_organizations_ids_are_refused() {
    let Some(app) = App::spawn().await else { return };
    let run = Uuid::new_v4();
    let (a, b) = (format!("test-iso-a-{run}"), format!("test-iso-b-{run}"));

    let mut ids = Vec::new();
    for tenant in [&a, &b] {
        let employee = app.create(tenant, "/employees", json!({ "name": "Kim", "email": format!("kim@{tenant}.test") })).await;
        let shift = app.create(tenant, "/shifts", json!({ "name": "Early", "short_name": "E", "color": "#006ce0" })).await;
        let ward = app.create(tenant, "/workstations", json!({ "name": "ICU", "active_shift_ids": [] })).await;
        let capability = app.create(tenant, "/capabilities", json!({ "name": "Triage" })).await;
        ids.push((employee, shift, ward, capability));
    }
    let (their_employee, their_shift, their_ward, their_capability) = ids[0].clone();
    let (employee, shift, ward, _capability) = ids[1].clone();

    // B's own entry, to try to move onto A's shift and ward.
    let entry = app
        .create(&b, &format!("/employees/{employee}/confirmed-shift-plans"), json!({ "date": "2098-03-02", "shift_id": shift }))
        .await;
    let before = app.rows(&b);

    let day = "2098-03-03";
    let attempts = [
        (Method::POST, "/unavailabilities".to_string(), json!({ "employee_id": their_employee, "unavailable_date": day })),
        (Method::POST, "/unavailabilities".to_string(), json!({ "employee_id": employee, "unavailable_date": day, "shift_id": their_shift })),
        (Method::POST, format!("/employees/{their_employee}/confirmed-shift-plans"), json!({ "date": day, "is_present": false, "absence_type": "sick" })),
        (Method::POST, format!("/employees/{employee}/confirmed-shift-plans"), json!({ "date": day, "shift_id": their_shift })),
        (Method::POST, format!("/employees/{employee}/confirmed-shift-plans"), json!({ "date": day, "workstation_id": their_ward })),
        (Method::PUT, format!("/confirmed-shift-plans/{entry}"), json!({ "shift_id": their_shift })),
        (Method::PUT, format!("/confirmed-shift-plans/{entry}"), json!({ "workstation_id": their_ward })),
        (Method::POST, format!("/employees/{their_employee}/available-shifts"), json!({ "shift_id": shift })),
        (Method::POST, format!("/employees/{employee}/available-shifts"), json!({ "shift_id": their_shift })),
        (Method::POST, format!("/workstations/{their_ward}/required-capabilities"), json!({ "capability_id": their_capability })),
        (Method::POST, format!("/workstations/{ward}/required-capabilities"), json!({ "capability_id": their_capability })),
        (Method::POST, format!("/employees/{their_employee}/shift-assignments"), json!({ "date": day, "shift_id": shift })),
        (Method::POST, format!("/employees/{employee}/shift-assignments"), json!({ "date": day, "shift_id": their_shift })),
        (Method::POST, "/shift-wishes".to_string(), json!({ "employee_id": their_employee, "shift_id": shift, "wish_date": day })),
        (Method::POST, "/shift-wishes".to_string(), json!({ "employee_id": employee, "shift_id": their_shift, "wish_date": day })),
        (Method::POST, format!("/shifts/{their_shift}/weekday-times"), json!({ "weekday": 0, "start_time": "06:00", "end_time": "14:00" })),
    ];

    let mut accepted = Vec::new();
    for (method, path, body) in attempts {
        let (status, answer) = app.send(&b, method.clone(), &path, body.clone()).await;
        if status != 400 && status != 404 {
            accepted.push(format!("{method} {path} {body} -> {status} {answer}"));
        }
    }
    let after = app.rows(&b);
    app.cleanup(&[&a, &b]);
    assert!(accepted.is_empty(), "not refused:\n{}", accepted.join("\n"));
    assert_eq!(after, before, "something was stored");
}
