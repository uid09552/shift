//! Starting solver runs is capped per organization, across the routes that do it.

use std::sync::Arc;

use std::time::Duration;

use axum::body::Body;
use diesel::r2d2::{ConnectionManager, Pool};
use axum::http::{header, Method, Request, StatusCode};
use shift::repository::AppState;
use shift::server::create_router;
use shift::services::rate_limit::RateLimiter;
use tower::ServiceExt;

/// None without a database, like the other tests that need one.
fn test_pool() -> Option<Arc<shift::database::DbPool>> {
    let url = std::env::var("DATABASE_URL")
        .unwrap_or_else(|_| "postgresql://postgres:postgres@localhost:5432/shift".into());
    let pool = Pool::builder()
        .max_size(2)
        .connection_timeout(Duration::from_secs(2))
        .build(ConnectionManager::new(url))
        .ok()?;
    Some(Arc::new(pool))
}

#[tokio::test]
async fn solver_runs_beyond_the_limit_are_refused() {
    let Some(pool) = test_pool() else { return };
    let mut state = AppState::new(pool);
    state.dev_mode = true;
    state.default_tenant_id = "rate-limit-test".into();
    state.solver_limiter = Arc::new(RateLimiter::new(2));
    let router = create_router(state);

    // An empty body is refused by the handler, but it counts: the limit is in
    // front of it.
    let call = |path: &'static str| {
        let router = router.clone();
        async move {
            let request = Request::builder()
                .method(Method::POST)
                .uri(path)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from("not json"))
                .unwrap();
            router.oneshot(request).await.unwrap()
        }
    };

    assert_ne!(call("/api/v1/planner/plan").await.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_ne!(call("/api/v1/planner/scenarios").await.status(), StatusCode::TOO_MANY_REQUESTS);
    let refused = call("/api/v1/planner/plan").await;
    assert_eq!(refused.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(refused.headers().contains_key(header::RETRY_AFTER));
}
