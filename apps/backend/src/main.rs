use anyhow::{Context, Result, bail};
use axum::{
    Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Query, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::post,
};
use rusqlite::Connection;
use serde::Deserialize;
use std::{env, path::PathBuf, sync::Arc};
use tokio::sync::Mutex;

struct AppState {
    http: reqwest::Client,
    gcs: String,
    bucket: String,
    token: Option<String>,
    extension: PathBuf,
    lock: Mutex<()>,
}

#[derive(Deserialize)]
struct SyncQuery {
    username: String,
    since: i64,
}

#[derive(Deserialize)]
struct ObjectMetadata {
    generation: String,
}

#[tokio::main]
async fn main() -> Result<()> {
    let state = Arc::new(AppState {
        http: reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .build()?,
        gcs: env::var("STORAGE_EMULATOR_HOST").unwrap_or_else(|_| "http://127.0.0.1:4443".into()),
        bucket: env::var("GCS_BUCKET").unwrap_or_else(|_| "app-storage".into()),
        token: env::var("GCS_ACCESS_TOKEN").ok(),
        extension: PathBuf::from(
            env::var("SQLITE_SYNC_EXTENSION")
                .context("Set SQLITE_SYNC_EXTENSION to the native cloudsync library")?,
        ),
        lock: Mutex::new(()),
    });
    // Fail early if the configured native extension cannot be loaded.
    let db = open_database(&state.extension, ":memory:")?;
    db.query_row("SELECT cloudsync_terminate()", [], |_| Ok(()))?;
    db.close().map_err(|(_, error)| error)?;
    let app = Router::new()
        .route("/sync", post(sync))
        .layer(DefaultBodyLimit::max(32 * 1024 * 1024))
        .with_state(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:3001").await?;
    println!("OlaNote sync listening on http://127.0.0.1:3001/sync");
    axum::serve(listener, app).await?;
    Ok(())
}

async fn sync(
    State(state): State<Arc<AppState>>,
    Query(query): Query<SyncQuery>,
    body: Bytes,
) -> Response {
    // Match the frontend's existing single local development account.
    if query.username != "kiran" || query.since < 0 {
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

impl AppState {
    fn request(&self, method: reqwest::Method, url: reqwest::Url) -> reqwest::RequestBuilder {
        let request = self.http.request(method, url);
        match &self.token {
            Some(token) => request.bearer_auth(token),
            None => request,
        }
    }

    fn url(&self, segments: &[&str]) -> Result<reqwest::Url> {
        let mut url = reqwest::Url::parse(&self.gcs)?;
        url.path_segments_mut()
            .map_err(|_| anyhow::anyhow!("Invalid GCS URL"))?
            .clear()
            .extend(segments);
        Ok(url)
    }
}

async fn exchange(state: &AppState, query: SyncQuery, body: Bytes) -> Result<(i64, Vec<u8>)> {
    let _guard = state.lock.lock().await;
    let object = format!("user/{}/apps/olanote/olanote.sqlite3", query.username);
    let url = state.url(&["storage", "v1", "b", &state.bucket, "o", &object])?;
    let response = state
        .request(reqwest::Method::GET, url.clone())
        .send()
        .await?;
    let (generation, database) = if response.status() == reqwest::StatusCode::NOT_FOUND {
        ("0".to_owned(), None)
    } else {
        let metadata: ObjectMetadata = response.error_for_status()?.json().await?;
        let bytes = state
            .request(reqwest::Method::GET, url)
            .query(&[("alt", "media"), ("generation", &metadata.generation)])
            .send()
            .await?
            .error_for_status()?
            .bytes()
            .await?;
        (metadata.generation, Some(bytes))
    };
    let extension = state.extension.clone();
    let since = query.since;
    let (version, payload, file) = tokio::task::spawn_blocking(move || -> Result<_> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("olanote.sqlite3");
        if let Some(database) = database {
            std::fs::write(&path, database)?;
        }
        let mut db = open_database(&extension, &path)?;
        let result = merge(&mut db, since, &body);
        db.query_row("SELECT cloudsync_terminate()", [], |_| Ok(()))?;
        db.close().map_err(|(_, error)| error)?;
        let (version, payload) = result?;
        Ok((version, payload, std::fs::read(path)?))
    })
    .await??;
    let upload = state.url(&["upload", "storage", "v1", "b", &state.bucket, "o"])?;
    state
        .request(reqwest::Method::POST, upload)
        .query(&[
            ("uploadType", "media"),
            ("name", &object),
            ("ifGenerationMatch", &generation),
        ])
        .header(header::CONTENT_TYPE.as_str(), "application/octet-stream")
        .body(file)
        .send()
        .await?
        .error_for_status()?;
    Ok((version, payload))
}

fn open_database(
    extension: &std::path::Path,
    path: impl AsRef<std::path::Path>,
) -> Result<Connection> {
    let db = Connection::open(path)?;
    // Only load the administrator-configured extension, then disable extension loading.
    unsafe {
        let _guard = rusqlite::LoadExtensionGuard::new(&db)?;
        db.load_extension(extension, None::<&str>)?;
    }
    db.execute_batch("PRAGMA journal_mode = DELETE;")?;
    Ok(db)
}

fn merge(db: &mut Connection, since: i64, body: &[u8]) -> Result<(i64, Vec<u8>)> {
    let tx = db.transaction()?;
    tx.execute_batch("PRAGMA defer_foreign_keys = ON;")?;
    let initialized: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name = 'pages')",
        [],
        |row| row.get(0),
    )?;
    if !initialized {
        tx.execute_batch(include_str!(
            "../../frontend/src/data/db/migrations/0000_pages.sql"
        ))?;
    }
    let needs_defaults: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('pages') WHERE name IN ('title', 'document', 'sort_order') AND dflt_value IS NULL)",
        [],
        |row| row.get(0),
    )?;
    let tracked: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name = 'pages_cloudsync' AND type = 'table')",
        [],
        |row| row.get(0),
    )?;
    if needs_defaults {
        if tracked {
            tx.query_row("SELECT cloudsync_begin_alter('pages')", [], |_| Ok(()))?;
        }
        tx.execute_batch(include_str!(
            "../../frontend/src/data/db/migrations/0001_pages_sync_defaults.sql"
        ))?;
        if tracked {
            tx.query_row("SELECT cloudsync_commit_alter('pages')", [], |_| Ok(()))?;
        }
    }
    if !tracked {
        tx.query_row("SELECT cloudsync_init('pages', 'cls')", [], |_| Ok(()))?;
    }
    let before: i64 = tx.query_row(
        "SELECT COALESCE(MAX(db_version), 0) FROM cloudsync_changes",
        [],
        |row| row.get(0),
    )?;
    if since > before {
        bail!("Remote checkpoint exceeds stored version");
    }
    if !body.is_empty() {
        tx.query_row("SELECT cloudsync_payload_apply(?1)", [body], |_| Ok(()))?;
    }
    let version = tx.query_row(
        "SELECT COALESCE(MAX(db_version), 0) FROM cloudsync_changes",
        [],
        |row| row.get(0),
    )?;
    let payload: Option<Vec<u8>> = tx.query_row(
        "SELECT cloudsync_payload_encode(tbl, pk, col_name, col_value, col_version, db_version, site_id, cl, seq) FROM cloudsync_changes WHERE db_version > ?1 AND db_version <= ?2",
        [since, version], |row| row.get(0),
    )?;
    tx.commit()?;
    Ok((version, payload.unwrap_or_default()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires SQLITE_SYNC_EXTENSION and its native dependencies"]
    fn merge_upgrades_existing_database_and_applies_new_rows() -> Result<()> {
        let extension = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .join(env::var("SQLITE_SYNC_EXTENSION")?);
        let mut destination = open_database(&extension, ":memory:")?;
        let source = open_database(&extension, ":memory:")?;
        for db in [&destination, &source] {
            db.execute_batch(include_str!(
                "../../frontend/src/data/db/migrations/0000_pages.sql"
            ))?;
            db.query_row("SELECT cloudsync_init('pages', 'cls', 2)", [], |_| Ok(()))?;
        }
        destination
            .execute_batch("INSERT INTO pages VALUES ('existing', NULL, 'Existing', '[]', 1);")?;
        let before: i64 =
            destination.query_row("SELECT MAX(db_version) FROM cloudsync_changes", [], |row| {
                row.get(0)
            })?;
        source.execute_batch("INSERT INTO pages VALUES ('new', NULL, 'Initial', '[]', 2); UPDATE pages SET title = 'Edited' WHERE id = 'new';")?;
        let incoming: Vec<u8> = source.query_row(
            "SELECT cloudsync_payload_encode(tbl, pk, col_name, col_value, col_version, db_version, site_id, cl, seq) FROM cloudsync_changes",
            [],
            |row| row.get(0),
        )?;
        let (version, _) = merge(&mut destination, before, &incoming)?;
        assert!(version > before);
        let title: String =
            destination.query_row("SELECT title FROM pages WHERE id = 'new'", [], |row| {
                row.get(0)
            })?;
        assert_eq!(title, "Edited");
        let existing: String =
            destination.query_row("SELECT title FROM pages WHERE id = 'existing'", [], |row| {
                row.get(0)
            })?;
        assert_eq!(existing, "Existing");
        assert_eq!(merge(&mut destination, version, &incoming)?.0, version);
        for db in [destination, source] {
            db.query_row("SELECT cloudsync_terminate()", [], |_| Ok(()))?;
            db.close().map_err(|(_, error)| error)?;
        }
        Ok(())
    }
}
