mod database;
mod mcp;
mod state;

use anyhow::Result;
use axum::{
    Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Query, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::post,
};
use mcp::OlanoteMcp;
use rmcp::transport::streamable_http_server::{
    StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
};
use serde::Deserialize;
use state::AppState;
use std::sync::Arc;

#[derive(Deserialize)]
struct SyncQuery {
    username: String,
    since: i64,
}

#[tokio::main]
async fn main() -> Result<()> {
    let state = AppState::from_env()?;
    // Fail early if the configured native extension cannot be loaded.
    let db = database::open_database(&state.extension, ":memory:")?;
    db.query_row("SELECT cloudsync_terminate()", [], |_| Ok(()))?;
    db.close().map_err(|(_, error)| error)?;
    let mcp_state = state.clone();
    let mcp_service = StreamableHttpService::new(
        move || Ok(OlanoteMcp::new(mcp_state.clone())),
        LocalSessionManager::default().into(),
        StreamableHttpServerConfig::default()
            .with_legacy_session_mode(false)
            .with_json_response(true),
    );
    let app = Router::new()
        .route("/sync", post(sync))
        .route_service("/mcp", mcp_service)
        .layer(DefaultBodyLimit::max(32 * 1024 * 1024))
        .with_state(state);
    let port: u16 = std::env::var("OLANOTE_PORT")
        .unwrap_or_else(|_| "3001".into())
        .parse()?;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    println!("OlaNote backend listening on http://127.0.0.1:{port} (sync: /sync, mcp: /mcp)");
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
        .upload_database(&query.username, &generation, file)
        .await?;
    Ok((version, payload))
}
