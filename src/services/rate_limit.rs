//! Caps how often one organization may start work that is expensive to run.
//! The count lives in this process: with several backend instances each keeps
//! its own.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{Request, State};
use axum::http::{header, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use super::tenant::TenantContext;

const WINDOW: Duration = Duration::from_secs(60);

pub struct RateLimiter {
    /// Calls allowed per key in any 60 seconds; 0 = no limit.
    per_minute: usize,
    calls: Mutex<HashMap<String, VecDeque<Instant>>>,
}

impl RateLimiter {
    pub fn new(per_minute: usize) -> Self {
        Self { per_minute, calls: Mutex::new(HashMap::new()) }
    }

    /// Counts a call for `key`, or says how long to wait before the next one.
    pub fn check(&self, key: &str) -> Result<(), Duration> {
        self.check_at(key, Instant::now())
    }

    fn check_at(&self, key: &str, now: Instant) -> Result<(), Duration> {
        if self.per_minute == 0 {
            return Ok(());
        }
        let mut calls = self.calls.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let recent = calls.entry(key.to_string()).or_default();
        while recent.front().is_some_and(|at| now.duration_since(*at) >= WINDOW) {
            recent.pop_front();
        }
        if recent.len() >= self.per_minute {
            let oldest = recent.front().copied().unwrap_or(now);
            return Err(WINDOW - now.duration_since(oldest));
        }
        recent.push_back(now);
        Ok(())
    }
}

/// Route layer for the calls that start a solver run; runs after authentication.
pub async fn limit_solver_runs(State(limiter): State<Arc<RateLimiter>>, request: Request, next: Next) -> Response {
    let tenant = request.extensions().get::<TenantContext>().map(|t| t.0.clone()).unwrap_or_default();
    match limiter.check(&tenant) {
        Ok(()) => next.run(request).await,
        Err(wait) => (
            StatusCode::TOO_MANY_REQUESTS,
            [(header::RETRY_AFTER, (wait.as_secs() + 1).to_string())],
            "too many planning runs started; try again shortly",
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_gets_its_calls_per_minute_and_no_more() {
        let limiter = RateLimiter::new(2);
        let start = Instant::now();
        assert!(limiter.check_at("a", start).is_ok());
        assert!(limiter.check_at("a", start).is_ok());
        assert_eq!(limiter.check_at("a", start + Duration::from_secs(20)), Err(Duration::from_secs(40)));
        assert!(limiter.check_at("b", start).is_ok(), "another key is counted apart");
        assert!(limiter.check_at("a", start + WINDOW).is_ok(), "the minute has passed");
    }

    #[test]
    fn zero_switches_the_limit_off() {
        let limiter = RateLimiter::new(0);
        assert!((0..1000).all(|_| limiter.check("a").is_ok()));
    }
}
