mod database;
mod litestream;
mod mcp;
mod presign;
mod state;

use anyhow::Result;
use axum::{
    Router,
    extract::DefaultBodyLimit,
    http::{Method, header},
    routing::{get, post},
};
use mcp::OlanoteMcp;
use rmcp::transport::streamable_http_server::{
    StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
};
use state::AppState;
use tower_http::cors::{AllowHeaders, Any, CorsLayer};

fn cors_layer() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
        .allow_headers(AllowHeaders::mirror_request())
        .expose_headers([
            header::HeaderName::from_static("mcp-session-id"),
            header::HeaderName::from_static("x-goog-generation"),
        ])
}

fn allowed_hosts(raw: Option<&str>) -> Vec<String> {
    let hosts: Vec<String> = raw
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|host| !host.is_empty())
        .map(ToOwned::to_owned)
        .collect();
    if hosts.is_empty() {
        vec!["localhost".into(), "127.0.0.1".into(), "::1".into()]
    } else {
        hosts
    }
}

fn mcp_config(allowed_hosts: Vec<String>) -> StreamableHttpServerConfig {
    StreamableHttpServerConfig::default()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .with_allowed_hosts(allowed_hosts)
}

#[tokio::main]
async fn main() -> Result<()> {
    let state = AppState::from_env().await?;
    // Fail early if the configured native extension cannot be loaded.
    let db = database::open_database(&state.extension, ":memory:")?;
    db.query_row("SELECT cloudsync_terminate()", [], |_| Ok(()))?;
    db.close().map_err(|(_, error)| error)?;
    let mcp_state = state.clone();
    let allowed_hosts = allowed_hosts(std::env::var("OLANOTE_ALLOWED_HOSTS").ok().as_deref());
    let mcp_service = StreamableHttpService::new(
        move || Ok(OlanoteMcp::new(mcp_state.clone())),
        LocalSessionManager::default().into(),
        mcp_config(allowed_hosts),
    );
    let app = Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/storage/presign", post(presign::presign))
        .route_service("/mcp", mcp_service)
        .layer(DefaultBodyLimit::max(4096))
        .layer(cors_layer())
        .with_state(state);
    let host = std::env::var("OLANOTE_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let port: u16 = std::env::var("OLANOTE_PORT")
        .or_else(|_| std::env::var("PORT"))
        .unwrap_or_else(|_| "3001".into())
        .parse()?;
    let listener = tokio::net::TcpListener::bind((host.as_str(), port)).await?;
    println!(
        "OlaNote backend listening on http://{host}:{port} (health: /health, presign: /storage/presign, mcp: /mcp)"
    );
    axum::serve(listener, app).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Body, http::Request, http::StatusCode};
    use tower::ServiceExt;

    #[derive(Clone)]
    struct TestMcp;

    impl rmcp::ServerHandler for TestMcp {}

    fn mcp_router(allowed_hosts: Vec<String>) -> Router {
        let service = StreamableHttpService::new(
            || Ok(TestMcp),
            LocalSessionManager::default().into(),
            mcp_config(allowed_hosts),
        );
        Router::new().route_service("/mcp", service)
    }

    #[test]
    fn allowed_hosts_defaults_and_parses() {
        let loopback = vec!["localhost", "127.0.0.1", "::1"];
        assert_eq!(allowed_hosts(None), loopback);
        assert_eq!(allowed_hosts(Some("")), loopback);
        assert_eq!(allowed_hosts(Some(" , , ")), loopback);
        assert_eq!(
            allowed_hosts(Some(" olanote-sdbxmgstba-el.a.run.app , ,example.test ")),
            vec!["olanote-sdbxmgstba-el.a.run.app", "example.test"]
        );
    }

    #[tokio::test]
    async fn mcp_allows_configured_host_and_rejects_others() {
        let app = mcp_router(allowed_hosts(Some("olanote-sdbxmgstba-el.a.run.app")));
        for (host, expected) in [
            (
                "olanote-sdbxmgstba-el.a.run.app",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            ("evil.example", StatusCode::FORBIDDEN),
        ] {
            let request = Request::builder()
                .method(Method::DELETE)
                .uri("/mcp")
                .header(header::HOST, host)
                .body(Body::empty())
                .unwrap();
            let response = app.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), expected, "host {host}");
        }
    }

    #[tokio::test]
    async fn cors_allows_preflight_for_presign_and_mcp() {
        let app = Router::new()
            .route("/storage/presign", post(|| async { StatusCode::OK }))
            .route("/mcp", post(|| async { StatusCode::OK }))
            .layer(cors_layer());

        for route in ["/storage/presign", "/mcp"] {
            let preflight = Request::builder()
                .method(Method::OPTIONS)
                .uri(route)
                .header(header::ORIGIN, "https://example.test")
                .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
                .header(
                    header::ACCESS_CONTROL_REQUEST_HEADERS,
                    "content-type,authorization",
                )
                .body(Body::empty())
                .unwrap();
            let response = app.clone().oneshot(preflight).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
            assert_eq!(
                response.headers()[header::ACCESS_CONTROL_ALLOW_HEADERS],
                "content-type,authorization"
            );

            let request = Request::builder()
                .method(Method::POST)
                .uri(route)
                .header(header::ORIGIN, "https://example.test")
                .body(Body::empty())
                .unwrap();
            let response = app.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
            let exposed = response.headers()[header::ACCESS_CONTROL_EXPOSE_HEADERS]
                .to_str()
                .unwrap();
            assert!(exposed.contains("mcp-session-id"));
            assert!(exposed.contains("x-goog-generation"));
        }
    }
}
