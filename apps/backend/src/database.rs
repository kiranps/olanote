use crate::{
    litestream::{
        MANIFEST_KEY, MAX_RETRIES, Manifest, SNAPSHOT_INTERVAL, VersionedKey, delta_key,
        encode_manifest, gunzip, gzip, object_name, parse_manifest, snapshot_key,
    },
    state::{AppState, is_precondition_failed},
};
use anyhow::{Result, bail};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fmt;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub id: String,
    pub parent_id: Option<String>,
    pub title: String,
    pub document: Value,
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PageMetadata {
    pub id: String,
    pub parent_id: Option<String>,
    pub title: String,
    pub sort_order: i64,
    pub has_children: bool,
}

#[derive(Debug, Default, Clone)]
pub struct CreatePageInput {
    pub id: Option<String>,
    pub parent_id: Option<String>,
    pub title: Option<String>,
    pub document: Option<Value>,
    pub sort_order: Option<i64>,
}

#[derive(Debug, Default, Clone)]
pub struct UpdatePageInput {
    pub parent_id: Option<Option<String>>,
    pub title: Option<String>,
    pub document: Option<Value>,
    pub sort_order: Option<i64>,
}

#[derive(Debug)]
pub enum PageError {
    Validation(String),
    NotFound(String),
    Conflict(String),
    Internal(anyhow::Error),
}

impl PageError {
    fn internal(error: impl Into<anyhow::Error>) -> Self {
        Self::Internal(error.into())
    }
}

impl fmt::Display for PageError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Validation(message) | Self::NotFound(message) | Self::Conflict(message) => {
                formatter.write_str(message)
            }
            Self::Internal(error) => write!(formatter, "{error:#}"),
        }
    }
}

impl std::error::Error for PageError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Internal(error) => Some(error.as_ref()),
            _ => None,
        }
    }
}

impl From<anyhow::Error> for PageError {
    fn from(error: anyhow::Error) -> Self {
        Self::Internal(error)
    }
}

impl From<rusqlite::Error> for PageError {
    fn from(error: rusqlite::Error) -> Self {
        Self::internal(error)
    }
}

impl From<serde_json::Error> for PageError {
    fn from(error: serde_json::Error) -> Self {
        Self::internal(error)
    }
}

impl From<std::io::Error> for PageError {
    fn from(error: std::io::Error) -> Self {
        Self::internal(error)
    }
}

pub async fn list_pages(state: &AppState) -> Result<Vec<PageMetadata>, PageError> {
    Ok(with_read_snapshot(state, list_pages_conn)
        .await?
        .unwrap_or_default())
}

pub async fn get_page(state: &AppState, id: &str) -> Result<Page, PageError> {
    let id = id.to_owned();
    let lookup = id.clone();
    let page = with_read_snapshot(state, move |db| get_page_conn(db, &lookup)).await?;
    page.ok_or_else(|| PageError::NotFound(format!("Page '{id}' was not found")))
}

pub async fn create_page(state: &AppState, input: CreatePageInput) -> Result<Page, PageError> {
    mutate_database(state, move |tx| create_page_tx(tx, input)).await
}

pub async fn update_page(
    state: &AppState,
    id: &str,
    input: UpdatePageInput,
) -> Result<Page, PageError> {
    let id = id.to_owned();
    mutate_database(state, move |tx| update_page_tx(tx, &id, input)).await
}

pub async fn delete_page(state: &AppState, id: &str, cascade: bool) -> Result<(), PageError> {
    let id = id.to_owned();
    mutate_database(state, move |tx| delete_page_tx(tx, &id, cascade)).await
}

async fn download_payloads(state: &AppState, manifest: &Manifest) -> Result<Vec<Vec<u8>>> {
    let mut keys = Vec::with_capacity(1 + manifest.deltas.len());
    keys.push(manifest.snapshot.key.as_str());
    for delta in &manifest.deltas {
        keys.push(delta.key.as_str());
    }
    let mut payloads = Vec::with_capacity(keys.len());
    for key in keys {
        let object = state.read_object(&object_name(&state.user, key)).await?;
        let Some(bytes) = object.bytes else {
            bail!("Missing Litestream object '{key}'");
        };
        payloads.push(gunzip(&bytes)?);
    }
    Ok(payloads)
}

fn apply_payloads(db: &mut Connection, payloads: &[Vec<u8>]) -> Result<()> {
    let tx = db.transaction()?;
    tx.execute_batch("PRAGMA defer_foreign_keys = ON;")?;
    ensure_pages_schema(&tx)?;
    for payload in payloads {
        if !payload.is_empty() {
            tx.query_row("SELECT cloudsync_payload_apply(?1)", [payload], |_| Ok(()))?;
        }
    }
    tx.commit()?;
    Ok(())
}

fn encode_changes(db: &Connection, since: Option<i64>) -> Result<Vec<u8>> {
    let payload: Option<Vec<u8>> = match since {
        Some(since_version) => db.query_row(
            "SELECT cloudsync_payload_encode(tbl, pk, col_name, col_value, col_version, db_version, site_id, cl, seq)
             FROM cloudsync_changes
             WHERE db_version > ?1 AND site_id = cloudsync_siteid()",
            [since_version],
            |row| row.get(0),
        )?,
        None => db.query_row(
            "SELECT cloudsync_payload_encode(tbl, pk, col_name, col_value, col_version, db_version, site_id, cl, seq)
             FROM cloudsync_changes",
            [],
            |row| row.get(0),
        )?,
    };
    Ok(payload.unwrap_or_default())
}

async fn with_read_snapshot<T, F>(state: &AppState, operation: F) -> Result<Option<T>, PageError>
where
    T: Send + 'static,
    F: FnOnce(&Connection) -> Result<T, PageError> + Send + 'static,
{
    let manifest_obj = state
        .read_object(&object_name(&state.user, MANIFEST_KEY))
        .await
        .map_err(PageError::internal)?;
    let Some(manifest_bytes) = manifest_obj.bytes else {
        return Ok(None);
    };
    let manifest = parse_manifest(&manifest_bytes).map_err(PageError::internal)?;
    let payloads = download_payloads(state, &manifest)
        .await
        .map_err(PageError::internal)?;
    let extension = state.extension.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<T, PageError> {
        let mut db = open_database(&extension, ":memory:").map_err(PageError::internal)?;
        apply_payloads(&mut db, &payloads).map_err(PageError::internal)?;
        let value = operation(&db);
        db.query_row("SELECT cloudsync_terminate()", [], |_| Ok(()))?;
        db.close()
            .map_err(|(_, error)| PageError::internal(error))?;
        value
    })
    .await
    .map_err(PageError::internal)??;
    Ok(Some(result))
}

struct MutationArtifacts {
    next_manifest: Manifest,
    segment_key: String,
    segment_bytes: Vec<u8>,
    compact_snapshot: Option<(String, Vec<u8>)>,
}

async fn write_immutable_segment(
    state: &AppState,
    key: &str,
    compressed_bytes: Vec<u8>,
) -> Result<()> {
    match state
        .write_object(
            &object_name(&state.user, key),
            0,
            "application/gzip",
            compressed_bytes,
        )
        .await
    {
        Ok(_) => Ok(()),
        Err(error) if is_precondition_failed(&error) => {
            // Segment already exists (e.g. a retried attempt); treat as idempotent.
            Ok(())
        }
        Err(error) => Err(error),
    }
}

async fn mutate_database<T, F>(state: &AppState, operation: F) -> Result<T, PageError>
where
    T: Send + 'static,
    F: FnOnce(&Transaction) -> Result<T, PageError> + Clone + Send + 'static,
{
    let _guard = state.lock.lock().await;
    for _ in 0..MAX_RETRIES {
        let manifest_obj = state
            .read_object(&object_name(&state.user, MANIFEST_KEY))
            .await
            .map_err(PageError::internal)?;
        let (generation, existing_manifest, payloads) = match manifest_obj.bytes {
            Some(bytes) => {
                let manifest = parse_manifest(&bytes).map_err(PageError::internal)?;
                let payloads = download_payloads(state, &manifest)
                    .await
                    .map_err(PageError::internal)?;
                (manifest_obj.generation, Some(manifest), payloads)
            }
            None => (0, None, Vec::new()),
        };

        let extension = state.extension.clone();
        let op = operation.clone();
        let existing_clone = existing_manifest.clone();
        let (value, artifacts) = tokio::task::spawn_blocking(
            move || -> Result<(T, MutationArtifacts), PageError> {
                let mut db = open_database(&extension, ":memory:").map_err(PageError::internal)?;
                apply_payloads(&mut db, &payloads).map_err(PageError::internal)?;
                let before_version: i64 = db.query_row(
                    "SELECT COALESCE(MAX(db_version), 0) FROM cloudsync_changes",
                    [],
                    |row| row.get(0),
                )?;
                let value = {
                    let tx = db.transaction()?;
                    tx.execute_batch("PRAGMA defer_foreign_keys = ON;")?;
                    ensure_pages_schema(&tx)?;
                    let value = op(&tx)?;
                    tx.commit()?;
                    value
                };
                let artifacts = match existing_clone {
                    None => {
                        let key = snapshot_key(0);
                        let raw = encode_changes(&db, None).map_err(PageError::internal)?;
                        let compressed = gzip(&raw).map_err(PageError::internal)?;
                        let next_manifest = Manifest {
                            version: 0,
                            snapshot: VersionedKey {
                                version: 0,
                                key: key.clone(),
                            },
                            deltas: Vec::new(),
                        };
                        MutationArtifacts {
                            next_manifest,
                            segment_key: key,
                            segment_bytes: compressed,
                            compact_snapshot: None,
                        }
                    }
                    Some(manifest) => {
                        let next_version = manifest.version + 1;
                        let key = delta_key(next_version);
                        let raw = encode_changes(&db, Some(before_version))
                            .map_err(PageError::internal)?;
                        let compressed = gzip(&raw).map_err(PageError::internal)?;
                        let mut deltas = manifest.deltas;
                        deltas.push(VersionedKey {
                            version: next_version,
                            key: key.clone(),
                        });
                        let next_manifest = Manifest {
                            version: next_version,
                            snapshot: manifest.snapshot,
                            deltas,
                        };
                        let compact_snapshot = if next_manifest.version
                            - next_manifest.snapshot.version
                            >= SNAPSHOT_INTERVAL
                        {
                            let snap_key = snapshot_key(next_version);
                            let snap_raw =
                                encode_changes(&db, None).map_err(PageError::internal)?;
                            let snap_compressed = gzip(&snap_raw).map_err(PageError::internal)?;
                            Some((snap_key, snap_compressed))
                        } else {
                            None
                        };
                        MutationArtifacts {
                            next_manifest,
                            segment_key: key,
                            segment_bytes: compressed,
                            compact_snapshot,
                        }
                    }
                };
                db.query_row("SELECT cloudsync_terminate()", [], |_| Ok(()))?;
                db.close()
                    .map_err(|(_, error)| PageError::internal(error))?;
                Ok((value, artifacts))
            },
        )
        .await
        .map_err(PageError::internal)??;

        write_immutable_segment(state, &artifacts.segment_key, artifacts.segment_bytes)
            .await
            .map_err(PageError::internal)?;

        let manifest_bytes =
            encode_manifest(&artifacts.next_manifest).map_err(PageError::internal)?;
        let new_generation = match state
            .write_object(
                &object_name(&state.user, MANIFEST_KEY),
                generation,
                "application/json",
                manifest_bytes,
            )
            .await
        {
            Ok(new_generation) => new_generation,
            Err(error) if is_precondition_failed(&error) => continue,
            Err(error) => return Err(PageError::internal(error)),
        };

        if let Some((snap_key, snap_bytes)) = artifacts.compact_snapshot {
            write_immutable_segment(state, &snap_key, snap_bytes)
                .await
                .map_err(PageError::internal)?;
            let compacted = Manifest {
                version: artifacts.next_manifest.version,
                snapshot: VersionedKey {
                    version: artifacts.next_manifest.version,
                    key: snap_key,
                },
                deltas: Vec::new(),
            };
            let compacted_bytes = encode_manifest(&compacted).map_err(PageError::internal)?;
            // Best-effort compaction manifest update; if another writer raced, next sync compacts.
            let _ = state
                .write_object(
                    &object_name(&state.user, MANIFEST_KEY),
                    new_generation,
                    "application/json",
                    compacted_bytes,
                )
                .await;
        }
        return Ok(value);
    }
    Err(PageError::Conflict(
        "Concurrent workspace updates exceeded retry limit".to_owned(),
    ))
}

fn list_pages_conn(db: &Connection) -> Result<Vec<PageMetadata>, PageError> {
    if !table_exists(db, "pages")? {
        return Ok(Vec::new());
    }
    let mut statement = db.prepare(
        "SELECT p.id, p.parent_id, p.title, p.sort_order,
                EXISTS(SELECT 1 FROM pages child WHERE child.parent_id = p.id)
         FROM pages p
         ORDER BY p.sort_order, p.id",
    )?;
    let rows = statement.query_map([], |row| {
        Ok(PageMetadata {
            id: row.get(0)?,
            parent_id: row.get(1)?,
            title: row.get(2)?,
            sort_order: row.get(3)?,
            has_children: row.get::<_, i64>(4)? != 0,
        })
    })?;
    let mut pages = Vec::new();
    for page in rows {
        pages.push(page?);
    }
    Ok(pages)
}

fn get_page_conn(db: &Connection, id: &str) -> Result<Page, PageError> {
    if !table_exists(db, "pages")? {
        return Err(PageError::NotFound(format!("Page '{id}' was not found")));
    }
    fetch_page(db, id)
}

fn fetch_page(db: &Connection, id: &str) -> Result<Page, PageError> {
    let row = db
        .query_row(
            "SELECT parent_id, title, document, sort_order FROM pages WHERE id = ?1",
            [id],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            },
        )
        .optional()?;
    let Some((parent_id, title, document, sort_order)) = row else {
        return Err(PageError::NotFound(format!("Page '{id}' was not found")));
    };
    let document = serde_json::from_str(&document)?;
    Ok(Page {
        id: id.to_owned(),
        parent_id,
        title,
        document,
        sort_order,
    })
}

fn create_page_tx(tx: &Transaction, input: CreatePageInput) -> Result<Page, PageError> {
    let document = input.document.unwrap_or_else(|| Value::Array(Vec::new()));
    validate_document(&document)?;
    let id = input.id.unwrap_or_else(|| Uuid::new_v4().to_string());
    if id.trim().is_empty() {
        return Err(PageError::Validation(
            "Page id must not be empty".to_owned(),
        ));
    }
    if page_exists(tx, &id)? {
        return Err(PageError::Conflict(format!("Page '{id}' already exists")));
    }
    validate_parent(tx, input.parent_id.as_deref(), None)?;
    let sort_order = match input.sort_order {
        Some(sort_order) => sort_order,
        None => next_sort_order(tx)?,
    };
    let title = input.title.unwrap_or_default();
    tx.execute(
        "INSERT INTO pages (id, parent_id, title, document, sort_order)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, input.parent_id, title, document.to_string(), sort_order],
    )?;
    Ok(Page {
        id,
        parent_id: input.parent_id,
        title,
        document,
        sort_order,
    })
}

fn update_page_tx(tx: &Transaction, id: &str, input: UpdatePageInput) -> Result<Page, PageError> {
    let existing = fetch_page(tx, id)?;
    if input.parent_id.is_none()
        && input.title.is_none()
        && input.document.is_none()
        && input.sort_order.is_none()
    {
        return Ok(existing);
    }
    let parent_id = match input.parent_id {
        Some(parent_id) => {
            validate_parent(tx, parent_id.as_deref(), Some(id))?;
            parent_id
        }
        None => existing.parent_id,
    };
    let document = match input.document {
        Some(document) => {
            validate_document(&document)?;
            document
        }
        None => existing.document,
    };
    let title = input.title.unwrap_or(existing.title);
    let sort_order = input.sort_order.unwrap_or(existing.sort_order);
    tx.execute(
        "UPDATE pages
         SET parent_id = ?1, title = ?2, document = ?3, sort_order = ?4
         WHERE id = ?5",
        params![parent_id, title, document.to_string(), sort_order, id],
    )?;
    Ok(Page {
        id: id.to_owned(),
        parent_id,
        title,
        document,
        sort_order,
    })
}

fn delete_page_tx(tx: &Transaction, id: &str, cascade: bool) -> Result<(), PageError> {
    if !page_exists(tx, id)? {
        return Err(PageError::NotFound(format!("Page '{id}' was not found")));
    }
    if !cascade {
        let has_children: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM pages WHERE parent_id = ?1)",
            [id],
            |row| row.get(0),
        )?;
        if has_children {
            return Err(PageError::Conflict(format!(
                "Page '{id}' has child pages; pass cascade=true to delete its subtree"
            )));
        }
        tx.execute("DELETE FROM pages WHERE id = ?1", [id])?;
        return Ok(());
    }
    let mut statement = tx.prepare(
        "WITH RECURSIVE subtree(id, depth) AS (
             SELECT id, 0 FROM pages WHERE id = ?1
             UNION ALL
             SELECT child.id, subtree.depth + 1
             FROM pages child
             JOIN subtree ON child.parent_id = subtree.id
         )
         SELECT id FROM subtree ORDER BY depth DESC",
    )?;
    let ids = statement
        .query_map([id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(statement);
    for page_id in ids {
        tx.execute("DELETE FROM pages WHERE id = ?1", [page_id])?;
    }
    Ok(())
}

fn validate_document(document: &Value) -> Result<(), PageError> {
    if !document.is_array() {
        return Err(PageError::Validation(
            "document must be a JSON array".to_owned(),
        ));
    }
    Ok(())
}

fn page_exists(tx: &Transaction, id: &str) -> Result<bool, PageError> {
    Ok(tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pages WHERE id = ?1)",
        [id],
        |row| row.get(0),
    )?)
}

fn validate_parent(
    tx: &Transaction,
    parent_id: Option<&str>,
    current_id: Option<&str>,
) -> Result<(), PageError> {
    let Some(parent_id) = parent_id else {
        return Ok(());
    };
    if current_id == Some(parent_id) {
        return Err(PageError::Validation(
            "A page cannot be its own parent".to_owned(),
        ));
    }
    if !page_exists(tx, parent_id)? {
        return Err(PageError::Validation(format!(
            "Parent page '{parent_id}' does not exist"
        )));
    }
    if let Some(current_id) = current_id {
        let is_descendant: bool = tx.query_row(
            "WITH RECURSIVE descendants(id) AS (
                 SELECT id FROM pages WHERE parent_id = ?1
                 UNION ALL
                 SELECT page.id FROM pages page
                 JOIN descendants ON page.parent_id = descendants.id
             )
             SELECT EXISTS(SELECT 1 FROM descendants WHERE id = ?2)",
            params![current_id, parent_id],
            |row| row.get(0),
        )?;
        if is_descendant {
            return Err(PageError::Validation(format!(
                "Cannot move page '{current_id}' under its descendant '{parent_id}'"
            )));
        }
    }
    Ok(())
}

fn next_sort_order(tx: &Transaction) -> Result<i64, PageError> {
    Ok(tx.query_row(
        "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM pages",
        [],
        |row| row.get(0),
    )?)
}

fn table_exists(db: &Connection, name: &str) -> Result<bool, PageError> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1)",
        [name],
        |row| row.get(0),
    )?)
}

pub fn ensure_pages_schema(tx: &Transaction) -> rusqlite::Result<()> {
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
    Ok(())
}

pub fn open_database(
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

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!(
            "../../frontend/src/data/db/migrations/0000_pages.sql"
        ))
        .unwrap();
        db.execute_batch(include_str!(
            "../../frontend/src/data/db/migrations/0001_pages_sync_defaults.sql"
        ))
        .unwrap();
        db
    }

    fn insert_page(db: &Connection, id: &str, parent_id: Option<&str>, title: &str, order: i64) {
        db.execute(
            "INSERT INTO pages (id, parent_id, title, document, sort_order) VALUES (?1, ?2, ?3, '[]', ?4)",
            params![id, parent_id, title, order],
        )
        .unwrap();
    }

    #[test]
    fn lists_metadata_in_sort_order_with_children_flag() {
        let mut db = database();
        insert_page(&db, "root", None, "Root", 1);
        insert_page(&db, "child", Some("root"), "Child", 2);
        let tx = db.transaction().unwrap();
        tx.execute_batch("PRAGMA defer_foreign_keys = ON;").unwrap();
        let pages = list_pages_file_from_tx(&tx).unwrap();
        assert_eq!(
            pages,
            vec![
                PageMetadata {
                    id: "root".into(),
                    parent_id: None,
                    title: "Root".into(),
                    sort_order: 1,
                    has_children: true,
                },
                PageMetadata {
                    id: "child".into(),
                    parent_id: Some("root".into()),
                    title: "Child".into(),
                    sort_order: 2,
                    has_children: false,
                },
            ]
        );
        let page = fetch_page(&tx, "root").unwrap();
        assert_eq!(page.document, serde_json::json!([]));
        assert!(matches!(
            fetch_page(&tx, "missing"),
            Err(PageError::NotFound(_))
        ));
        tx.commit().unwrap();
    }

    #[test]
    fn creates_with_defaults_and_rejects_duplicate_ids() {
        let mut db = database();
        let tx = db.transaction().unwrap();
        let page = create_page_tx(
            &tx,
            CreatePageInput {
                id: Some("new".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(page.title, "");
        assert_eq!(page.document, serde_json::json!([]));
        assert_eq!(page.sort_order, 1);
        assert_eq!(page.parent_id, None);
        assert!(matches!(
            create_page_tx(
                &tx,
                CreatePageInput {
                    id: Some("new".into()),
                    ..Default::default()
                }
            ),
            Err(PageError::Conflict(_))
        ));
        assert!(matches!(
            create_page_tx(
                &tx,
                CreatePageInput {
                    parent_id: Some("missing".into()),
                    ..Default::default()
                }
            ),
            Err(PageError::Validation(_))
        ));
        assert!(matches!(
            create_page_tx(
                &tx,
                CreatePageInput {
                    document: Some(serde_json::json!({})),
                    ..Default::default()
                }
            ),
            Err(PageError::Validation(_))
        ));
    }

    #[test]
    fn updates_partially_and_rejects_cycles() {
        let mut db = database();
        insert_page(&db, "root", None, "Root", 1);
        insert_page(&db, "child", Some("root"), "Child", 2);
        let tx = db.transaction().unwrap();
        let updated = update_page_tx(
            &tx,
            "root",
            UpdatePageInput {
                title: Some("Renamed".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(updated.title, "Renamed");
        assert_eq!(updated.sort_order, 1);
        assert_eq!(
            fetch_page(&tx, "child").unwrap().parent_id,
            Some("root".into())
        );
        assert!(matches!(
            update_page_tx(
                &tx,
                "root",
                UpdatePageInput {
                    parent_id: Some(Some("child".into())),
                    ..Default::default()
                }
            ),
            Err(PageError::Validation(_))
        ));
        let moved = update_page_tx(
            &tx,
            "child",
            UpdatePageInput {
                parent_id: Some(None),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(moved.parent_id, None);
    }

    #[test]
    fn deletes_leaf_or_subtree_with_cascade() {
        let mut db = database();
        insert_page(&db, "root", None, "Root", 1);
        insert_page(&db, "child", Some("root"), "Child", 2);
        insert_page(&db, "grandchild", Some("child"), "Grandchild", 3);
        let tx = db.transaction().unwrap();
        assert!(matches!(
            delete_page_tx(&tx, "root", false),
            Err(PageError::Conflict(_))
        ));
        delete_page_tx(&tx, "grandchild", false).unwrap();
        assert!(matches!(
            delete_page_tx(&tx, "missing", false),
            Err(PageError::NotFound(_))
        ));
        delete_page_tx(&tx, "root", true).unwrap();
        assert!(matches!(
            fetch_page(&tx, "root"),
            Err(PageError::NotFound(_))
        ));
        assert!(matches!(
            fetch_page(&tx, "child"),
            Err(PageError::NotFound(_))
        ));
    }

    fn list_pages_file_from_tx(tx: &Transaction) -> Result<Vec<PageMetadata>, PageError> {
        let mut statement = tx.prepare(
            "SELECT p.id, p.parent_id, p.title, p.sort_order,
                    EXISTS(SELECT 1 FROM pages child WHERE child.parent_id = p.id)
             FROM pages p
             ORDER BY p.sort_order, p.id",
        )?;
        let rows = statement.query_map([], |row| {
            Ok(PageMetadata {
                id: row.get(0)?,
                parent_id: row.get(1)?,
                title: row.get(2)?,
                sort_order: row.get(3)?,
                has_children: row.get::<_, i64>(4)? != 0,
            })
        })?;
        let mut pages = Vec::new();
        for page in rows {
            pages.push(page?);
        }
        Ok(pages)
    }

    #[test]
    #[ignore = "requires SQLITE_SYNC_EXTENSION and its native dependencies"]
    fn crud_writes_are_tracked_by_cloudsync() -> Result<()> {
        let extension = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .join(std::env::var("SQLITE_SYNC_EXTENSION")?);
        let mut db = open_database(&extension, ":memory:")?;
        let tx = db.transaction()?;
        tx.execute_batch("PRAGMA defer_foreign_keys = ON;")?;
        ensure_pages_schema(&tx)?;
        let page = create_page_tx(
            &tx,
            CreatePageInput {
                id: Some("crud".into()),
                title: Some("Created".into()),
                ..Default::default()
            },
        )?;
        assert_eq!(page.id, "crud");
        tx.commit()?;
        let version: i64 =
            db.query_row("SELECT MAX(db_version) FROM cloudsync_changes", [], |row| {
                row.get(0)
            })?;
        assert!(version > 0);
        db.query_row("SELECT cloudsync_terminate()", [], |_| Ok(()))?;
        db.close().map_err(|(_, error)| error)?;
        Ok(())
    }
}
