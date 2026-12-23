use crate::state::AppState;
use anyhow::{Result, bail};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{fmt, path::Path};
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

#[derive(Debug, Default)]
pub struct CreatePageInput {
    pub id: Option<String>,
    pub parent_id: Option<String>,
    pub title: Option<String>,
    pub document: Option<Value>,
    pub sort_order: Option<i64>,
}

#[derive(Debug, Default)]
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
    Ok(with_read_snapshot(state, list_pages_file)
        .await?
        .unwrap_or_default())
}

pub async fn get_page(state: &AppState, id: &str) -> Result<Page, PageError> {
    let id = id.to_owned();
    let lookup = id.clone();
    let page = with_read_snapshot(state, move |path| get_page_file(path, &lookup)).await?;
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

async fn with_read_snapshot<T, F>(state: &AppState, operation: F) -> Result<Option<T>, PageError>
where
    T: Send + 'static,
    F: FnOnce(&Path) -> Result<T, PageError> + Send + 'static,
{
    let object = state
        .download_database(&state.user)
        .await
        .map_err(PageError::internal)?;
    let Some(bytes) = object.bytes else {
        return Ok(None);
    };
    let result = tokio::task::spawn_blocking(move || -> Result<T, PageError> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("olanote.sqlite3");
        std::fs::write(&path, bytes)?;
        operation(&path)
    })
    .await
    .map_err(PageError::internal)??;
    Ok(Some(result))
}

async fn mutate_database<T, F>(state: &AppState, operation: F) -> Result<T, PageError>
where
    T: Send + 'static,
    F: FnOnce(&Transaction) -> Result<T, PageError> + Send + 'static,
{
    let _guard = state.lock.lock().await;
    let object = state
        .download_database(&state.user)
        .await
        .map_err(PageError::internal)?;
    let generation = object.generation;
    let database = object.bytes;
    let extension = state.extension.clone();
    let (result, file) = tokio::task::spawn_blocking(move || -> Result<(T, Vec<u8>), PageError> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("olanote.sqlite3");
        if let Some(database) = database {
            std::fs::write(&path, database)?;
        }
        let mut db = open_database(&extension, &path).map_err(PageError::internal)?;
        let result = (|| -> Result<T, PageError> {
            let tx = db.transaction()?;
            tx.execute_batch("PRAGMA defer_foreign_keys = ON;")?;
            ensure_pages_schema(&tx)?;
            let result = operation(&tx)?;
            tx.commit()?;
            Ok(result)
        })();
        let value = result?;
        db.query_row("SELECT cloudsync_terminate()", [], |_| Ok(()))?;
        db.close()
            .map_err(|(_, error)| PageError::internal(error))?;
        let file = std::fs::read(&path)?;
        Ok((value, file))
    })
    .await
    .map_err(PageError::internal)??;
    state
        .upload_database(&state.user, &generation, file)
        .await
        .map_err(PageError::internal)?;
    Ok(result)
}

fn list_pages_file(path: &Path) -> Result<Vec<PageMetadata>, PageError> {
    let db = Connection::open(path)?;
    if !table_exists(&db, "pages")? {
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

fn get_page_file(path: &Path, id: &str) -> Result<Page, PageError> {
    let db = Connection::open(path)?;
    if !table_exists(&db, "pages")? {
        return Err(PageError::NotFound(format!("Page '{id}' was not found")));
    }
    fetch_page(&db, id)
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

pub fn merge(db: &mut Connection, since: i64, body: &[u8]) -> Result<(i64, Vec<u8>)> {
    let tx = db.transaction()?;
    tx.execute_batch("PRAGMA defer_foreign_keys = ON;")?;
    ensure_pages_schema(&tx)?;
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
    fn merge_upgrades_existing_database_and_applies_new_rows() -> Result<()> {
        let extension = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .join(std::env::var("SQLITE_SYNC_EXTENSION")?);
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
