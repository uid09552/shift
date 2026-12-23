//! `/users` against a stand-in for Keycloak's admin API.
//!
//! Shift roles are realm roles: they apply in every organization an account
//! belongs to. So an admin may only change the roles of accounts that belong to
//! their own organization alone. No database is needed — auditing is best effort.

mod common;

use std::collections::{BTreeMap, BTreeSet};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use diesel::r2d2::{ConnectionManager, Pool};
use diesel::PgConnection;
use serde_json::{json, Value};

use common::TestKeys;
use shift::database::DbPool;
use shift::repository::AppState;
use shift::services::keycloak::{KeycloakAdmin, KeycloakSettings};

#[derive(Default)]
struct Realm {
    /// User id → representation; the id doubles as the username.
    users: BTreeMap<String, Value>,
    /// Organization id (= alias) → member ids.
    members: BTreeMap<String, BTreeSet<String>>,
    roles: BTreeMap<String, BTreeSet<String>>,
    /// Makes the "which organizations" lookup fail.
    lookup_broken: bool,
}

type Shared = Arc<Mutex<Realm>>;

fn role_list<'a>(names: impl IntoIterator<Item = &'a str>) -> Value {
    names.into_iter().map(|n| json!({ "id": n, "name": n })).collect()
}

fn role_names(body: &Value) -> Vec<String> {
    body.as_array().unwrap().iter().map(|r| r["name"].as_str().unwrap().to_string()).collect()
}

fn keycloak(realm: Shared) -> Router {
    let admin = Router::new()
        .route("/organizations", get(|State(r): State<Shared>| async move {
            let r = r.lock().unwrap();
            Json(r.members.keys().map(|o| json!({ "id": o, "alias": o })).collect::<Value>())
        }))
        .route(
            "/organizations/:org/members",
            get(|State(r): State<Shared>, Path(org): Path<String>| async move {
                let r = r.lock().unwrap();
                Json(r.members[&org].iter().map(|id| r.users[id].clone()).collect::<Value>())
            })
            .post(|State(r): State<Shared>, Path(org): Path<String>, id: String| async move {
                r.lock().unwrap().members.get_mut(&org).unwrap().insert(id);
                StatusCode::CREATED
            }),
        )
        .route("/organizations/:org/members/:id", delete(
            |State(r): State<Shared>, Path((org, id)): Path<(String, String)>| async move {
                r.lock().unwrap().members.get_mut(&org).unwrap().remove(&id);
                StatusCode::NO_CONTENT
            },
        ))
        .route("/organizations/members/:id/organizations", get(
            |State(r): State<Shared>, Path(id): Path<String>| async move {
                let r = r.lock().unwrap();
                if r.lookup_broken {
                    return StatusCode::INTERNAL_SERVER_ERROR.into_response();
                }
                let orgs = r.members.iter().filter(|(_, m)| m.contains(&id));
                Json(orgs.map(|(o, _)| json!({ "id": o, "alias": o })).collect::<Value>()).into_response()
            },
        ))
        .route("/roles", get(|| async { Json(role_list(["shift-admin", "shift-planner", "shift-viewer"])) }))
        .route(
            "/users",
            get(|State(r): State<Shared>, Query(q): Query<BTreeMap<String, String>>| async move {
                let r = r.lock().unwrap();
                let matches = |u: &&Value| ["username", "email"].iter().any(|k| q.get(*k).is_some_and(|v| u[*k] == v.as_str()));
                Json(r.users.values().filter(matches).cloned().collect::<Value>())
            })
            .post(|State(r): State<Shared>, Json(mut user): Json<Value>| async move {
                let id = user["username"].as_str().unwrap().to_string();
                user["id"] = json!(id);
                r.lock().unwrap().users.insert(id.clone(), user);
                (StatusCode::CREATED, [(header::LOCATION, format!("/users/{id}"))])
            }),
        )
        .route("/users/:id", get(|State(r): State<Shared>, Path(id): Path<String>| async move {
            Json(r.lock().unwrap().users[&id].clone())
        }))
        .route(
            "/users/:id/role-mappings/realm",
            get(|State(r): State<Shared>, Path(id): Path<String>| async move {
                let r = r.lock().unwrap();
                Json(role_list(r.roles.get(&id).into_iter().flatten().map(String::as_str)))
            })
            .post(|State(r): State<Shared>, Path(id): Path<String>, Json(body): Json<Value>| async move {
                r.lock().unwrap().roles.entry(id).or_default().extend(role_names(&body));
                StatusCode::NO_CONTENT
            })
            .delete(|State(r): State<Shared>, Path(id): Path<String>, Json(body): Json<Value>| async move {
                let mut r = r.lock().unwrap();
                let held = r.roles.entry(id).or_default();
                role_names(&body).iter().for_each(|n| { held.remove(n); });
                StatusCode::NO_CONTENT
            }),
        );
    async fn token() -> Response {
        Json(json!({ "access_token": "service-account", "expires_in": 300 })).into_response()
    }
    Router::new()
        .nest("/admin/realms/shift", admin)
        .route("/realms/shift/protocol/openid-connect/token", post(token))
        .with_state(realm)
}

async fn serve(app: Router) -> String {
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))).await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    format!("http://{addr}")
}

struct TestApp {
    base_url: String,
    keys: TestKeys,
    realm: Shared,
}

impl TestApp {
    /// Organizations `a` and `b`. `anna` is in `a`, `shared` in both, `ben` in
    /// `b`, `loose` in none; everyone but `loose` is a viewer.
    async fn spawn() -> Self {
        let mut realm = Realm::default();
        for id in ["anna", "shared", "ben", "loose"] {
            let user = json!({ "id": id, "username": id, "email": format!("{id}@clinic.test") });
            realm.users.insert(id.into(), user);
            if id != "loose" {
                realm.roles.insert(id.into(), BTreeSet::from(["shift-viewer".to_string()]));
            }
        }
        realm.members.insert("a".into(), BTreeSet::from(["anna".to_string(), "shared".to_string()]));
        realm.members.insert("b".into(), BTreeSet::from(["ben".to_string(), "shared".to_string()]));
        let realm = Arc::new(Mutex::new(realm));

        // Never connected to: audit entries fail quietly.
        let pool: DbPool = Pool::builder()
            .max_size(1)
            .connection_timeout(Duration::from_millis(50))
            .build_unchecked(ConnectionManager::<PgConnection>::new("postgresql://127.0.0.1:1/none"));
        let keys = TestKeys::serve().await;
        let mut state = AppState::new(Arc::new(pool));
        state.token_verifier = Some(keys.verifier());
        state.keycloak = Some(Arc::new(KeycloakAdmin::new(KeycloakSettings {
            url: serve(keycloak(realm.clone())).await,
            realm: "shift".into(),
            client_id: "shift-gateway".into(),
            client_secret: "test".into(),
        })));
        let base_url = serve(shift::server::create_router(state)).await;
        Self { base_url: format!("{base_url}/api/v1"), keys, realm }
    }

    /// A request by the admin of organization `a`.
    async fn send(&self, method: reqwest::Method, path: &str, body: Value) -> (u16, Value) {
        let token = self.keys.sign(json!({
            "sub": "the-admin",
            "tenant": ["a"],
            "realm_access": { "roles": ["shift-admin"] },
        }));
        let response = reqwest::Client::new()
            .request(method, format!("{}{path}", self.base_url))
            .header("x-access-token", token)
            .json(&body)
            .send()
            .await
            .expect("request");
        (response.status().as_u16(), response.json().await.unwrap_or(Value::Null))
    }

    fn roles(&self, id: &str) -> Vec<String> {
        self.realm.lock().unwrap().roles.get(id).into_iter().flatten().cloned().collect()
    }

    fn is_member(&self, org: &str, id: &str) -> bool {
        self.realm.lock().unwrap().members[org].contains(id)
    }
}

const ADMIN: [&str; 1] = ["shift-admin"];

#[tokio::test]
async fn an_account_of_another_organization_cannot_be_added() {
    let app = TestApp::spawn().await;
    for body in [
        json!({ "username": "ben", "roles": ADMIN }),
        json!({ "username": "other", "email": "ben@clinic.test", "roles": ADMIN }),
    ] {
        let (status, answer) = app.send(reqwest::Method::POST, "/users", body).await;
        assert_eq!(status, 409, "{answer}");
    }
    assert_eq!(app.roles("ben"), ["shift-viewer"]);
    assert!(!app.is_member("a", "ben"));
}

#[tokio::test]
async fn new_and_leftover_accounts_can_be_added() {
    let app = TestApp::spawn().await;
    for id in ["loose", "carla"] {
        let body = json!({ "username": id, "email": format!("{id}@clinic.test"), "roles": ["shift-planner"] });
        let (status, answer) = app.send(reqwest::Method::POST, "/users", body).await;
        assert_eq!(status, 200, "{answer}");
        assert!(app.is_member("a", id));
        assert_eq!(app.roles(id), ["shift-planner"]);
    }
    // The admin vouched for the address, so it links the login to the employee.
    assert_eq!(app.realm.lock().unwrap().users["carla"]["emailVerified"], true);

    let (status, _) = app.send(reqwest::Method::POST, "/users", json!({ "username": "dora" })).await;
    assert_eq!(status, 200);
    assert_eq!(app.realm.lock().unwrap().users["dora"]["emailVerified"], false, "no address to vouch for");
}

#[tokio::test]
async fn roles_change_only_on_accounts_of_this_organization_alone() {
    let app = TestApp::spawn().await;
    let (status, answer) = app.send(reqwest::Method::PUT, "/users/shared/roles", json!({ "roles": ADMIN })).await;
    assert_eq!(status, 409, "{answer}");
    assert_eq!(app.roles("shared"), ["shift-viewer"]);

    let (status, answer) = app.send(reqwest::Method::PUT, "/users/anna/roles", json!({ "roles": ADMIN })).await;
    assert_eq!(status, 200, "{answer}");
    assert_eq!(app.roles("anna"), ["shift-admin"]);
}

#[tokio::test]
async fn removing_a_shared_account_leaves_its_roles_for_the_other_organization() {
    let app = TestApp::spawn().await;
    for (id, left) in [("shared", vec!["shift-viewer"]), ("anna", vec![])] {
        let (status, answer) = app.send(reqwest::Method::DELETE, &format!("/users/{id}"), Value::Null).await;
        assert_eq!(status, 200, "{answer}");
        assert!(!app.is_member("a", id));
        assert_eq!(app.roles(id), left);
    }
    assert!(app.is_member("b", "shared"));
}

#[tokio::test]
async fn nothing_changes_while_the_membership_is_unknown() {
    let app = TestApp::spawn().await;
    app.realm.lock().unwrap().lookup_broken = true;
    let (status, _) = app.send(reqwest::Method::PUT, "/users/anna/roles", json!({ "roles": ADMIN })).await;
    assert!(status >= 500, "{status}");
    let (status, _) = app.send(reqwest::Method::DELETE, "/users/anna", Value::Null).await;
    assert!(status >= 500, "{status}");
    assert_eq!(app.roles("anna"), ["shift-viewer"]);
    assert!(app.is_member("a", "anna"));
}
