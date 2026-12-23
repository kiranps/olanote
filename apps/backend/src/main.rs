mod database;
mod mcp;
mod state;

use anyhow::Result;
use axum::{
    Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Query, State},
    http::{Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use mcp::OlanoteMcp;
use rmcp::transport::streamable_http_server::{
    StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
};
use serde::Deserialize;
use state::AppState;
use std::sync::Arc;
use tower_http::cors::{AllowHeaders, Any, CorsLayer};

#[derive(Deserialize)]
struct SyncQuery {
    username: String,
    since: i64,
}

fn cors_layer() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
        .allow_headers(AllowHeaders::mirror_request())
        .expose_headers([
            header::HeaderName::from_static("x-sync-version"),
            header::HeaderName::from_static("mcp-session-id"),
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
        .route("/sync", post(sync))
        .route_service("/mcp", mcp_service)
        .layer(DefaultBodyLimit::max(32 * 1024 * 1024))
        .layer(cors_layer())
        .with_state(state);
    let host = std::env::var("OLANOTE_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let port: u16 = std::env::var("OLANOTE_PORT")
        .or_else(|_| std::env::var("PORT"))
        .unwrap_or_else(|_| "3001".into())
        .parse()?;
    let listener = tokio::net::TcpListener::bind((host.as_str(), port)).await?;
    println!(
        "OlaNote backend listening on http://{host}:{port} (health: /health, sync: /sync, mcp: /mcp)"
    );
    axum::serve(listener, app).await?;
    Ok(())
}

async fn sync(
    State(state): State<Arc<AppState>>,
    Query(query): Query<SyncQuery>,
    body: Bytes,
) -> Response {
    // Match the frontend's single configured local development account.
    if query.username != state.user || query.since < 0 {
        return StatusCode::BAD_REQUEST.into_response();
    }
    match exchange(&state, query, body).await {
        Ok((version, payload)) => (
            [
                (
                    header::CONTENT_TYPE.as_str(),
                    "application/octet-stream".to_owned(),
                ),
                ("x-sync-version", version.to_string()),
            ],
            payload,
        )
            .into_response(),
        Err(error) => {
            eprintln!("Sync error: {error:#}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

async fn exchange(state: &AppState, query: SyncQuery, body: Bytes) -> Result<(i64, Vec<u8>)> {
    let _guard = state.lock.lock().await;
    let object = state.download_database(&query.username).await?;
    let generation = object.generation;
    let database = object.bytes;
    let extension = state.extension.clone();
    let since = query.since;
    let (version, payload, file) = tokio::task::spawn_blocking(move || -> Result<_> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("olanote.sqlite3");
        if let Some(database) = database {
            std::fs::write(&path, database)?;
        }
        let mut db = database::open_database(&extension, &path)?;
        let result = database::merge(&mut db, since, &body);
        db.query_row("SELECT cloudsync_terminate()", [], |_| Ok(()))?;
        db.close().map_err(|(_, error)| error)?;
        let (version, payload) = result?;
        Ok((version, payload, std::fs::read(path)?))
    })
    .await??;
    state
        .upload_database(&query.username, generation, file)
        .await?;
    Ok((version, payload))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Body, http::Request};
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
    async fn cors_allows_preflight_and_exposes_sync_headers() {
        let app = Router::new()
            .route("/sync", post(|| async { StatusCode::OK }))
            .route("/mcp", post(|| async { StatusCode::OK }))
            .layer(cors_layer());

        for route in ["/sync", "/mcp"] {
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
            assert!(exposed.contains("x-sync-version"));
            assert!(exposed.contains("mcp-session-id"));
        }
    }
}
