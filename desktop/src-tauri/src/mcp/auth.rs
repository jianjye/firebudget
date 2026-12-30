use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use axum::{
    extract::{Request, State},
    http::{header, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
};

pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone)]
pub struct AuthState {
    exact_host: String,
    token: Arc<RwLock<String>>,
    last_request_at: Arc<Mutex<Option<String>>>,
}

impl AuthState {
    pub fn new(
        exact_host: String,
        token: Arc<RwLock<String>>,
        last_request_at: Arc<Mutex<Option<String>>>,
    ) -> Self {
        Self {
            exact_host,
            token,
            last_request_at,
        }
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Order: exact Host (DNS-rebinding guard) -> no Origin (browser guard) -> bearer token.
/// Only authorized requests update `last_request_at`, and they run under a 30 s timeout.
pub async fn enforce(State(s): State<AuthState>, request: Request, next: Next) -> Response {
    let host_ok = request
        .headers()
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        == Some(s.exact_host.as_str());
    if !host_ok {
        return (StatusCode::BAD_REQUEST, "invalid host").into_response();
    }
    if request.headers().contains_key(header::ORIGIN) {
        return (StatusCode::FORBIDDEN, "browser origins are not allowed").into_response();
    }
    let presented = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or("");
    let ok = {
        let expected = s.token.read().map(|t| t.clone()).unwrap_or_default();
        !expected.is_empty() && constant_time_eq(presented.as_bytes(), expected.as_bytes())
    };
    if !ok {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if let Ok(mut last) = s.last_request_at.lock() {
        *last = Some(crate::domain::timestamps::now_iso());
    }
    match tokio::time::timeout(REQUEST_TIMEOUT, next.run(request)).await {
        Ok(r) => r,
        Err(_) => StatusCode::REQUEST_TIMEOUT.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        http::{Request, StatusCode},
        routing::post,
        Router,
    };
    use tower::ServiceExt;

    fn app(token: &str) -> Router {
        let state = AuthState::new(
            "127.0.0.1:37542".into(),
            Arc::new(RwLock::new(token.into())),
            Arc::new(Mutex::new(None)),
        );
        Router::new()
            .route("/mcp", post(|| async { "ok" }))
            .layer(axum::middleware::from_fn_with_state(state, enforce))
    }
    fn req(host: &str, auth: Option<&str>, origin: Option<&str>) -> Request<Body> {
        let mut b = Request::post("/mcp").header("host", host);
        if let Some(a) = auth {
            b = b.header("authorization", a);
        }
        if let Some(o) = origin {
            b = b.header("origin", o);
        }
        b.body(Body::empty()).unwrap()
    }

    #[tokio::test]
    async fn accepts_exact_host_and_bearer() {
        let r = app("t0k")
            .oneshot(req("127.0.0.1:37542", Some("Bearer t0k"), None))
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::OK);
    }
    #[tokio::test]
    async fn rejects_missing_or_wrong_token() {
        for auth in [None, Some("Bearer nope"), Some("t0k"), Some("bearer t0k")] {
            let r = app("t0k")
                .oneshot(req("127.0.0.1:37542", auth, None))
                .await
                .unwrap();
            assert_eq!(r.status(), StatusCode::UNAUTHORIZED, "{auth:?}");
        }
    }
    #[tokio::test]
    async fn rejects_wrong_host_even_with_token() {
        for host in ["localhost:37542", "127.0.0.1:1", "evil.example:37542"] {
            let r = app("t0k")
                .oneshot(req(host, Some("Bearer t0k"), None))
                .await
                .unwrap();
            assert_eq!(r.status(), StatusCode::BAD_REQUEST, "{host}");
        }
    }
    #[tokio::test]
    async fn rejects_any_origin_even_with_token() {
        let r = app("t0k")
            .oneshot(req(
                "127.0.0.1:37542",
                Some("Bearer t0k"),
                Some("http://localhost:3000"),
            ))
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::FORBIDDEN);
    }
    #[tokio::test]
    async fn records_last_request_only_when_authorized() {
        let last = Arc::new(Mutex::new(None));
        let state = AuthState::new(
            "127.0.0.1:37542".into(),
            Arc::new(RwLock::new("t0k".into())),
            last.clone(),
        );
        let r = Router::new()
            .route("/mcp", post(|| async { "ok" }))
            .layer(axum::middleware::from_fn_with_state(state, enforce));
        r.clone()
            .oneshot(req("127.0.0.1:37542", Some("Bearer bad"), None))
            .await
            .unwrap();
        assert!(last.lock().unwrap().is_none());
        r.oneshot(req("127.0.0.1:37542", Some("Bearer t0k"), None))
            .await
            .unwrap();
        assert!(last.lock().unwrap().is_some());
    }
}
