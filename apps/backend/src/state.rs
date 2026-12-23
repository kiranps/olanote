use anyhow::{Context, Result, bail};
use axum::{
    body::Bytes,
    http::{Extensions, HeaderMap, HeaderValue, header},
};
use google_cloud_auth::credentials::{self, CacheableResource, CredentialsProvider, EntityTag};
use google_cloud_storage::client::Storage;
use std::{env, path::PathBuf, sync::Arc, time::Duration};
use tokio::sync::Mutex;

pub struct AppState {
    storage: Storage,
    bucket: String,
    pub extension: PathBuf,
    pub user: String,
    pub lock: Mutex<()>,
}

pub struct DatabaseObject {
    pub generation: i64,
    pub bytes: Option<Vec<u8>>,
}

#[derive(Debug)]
struct StaticTokenCredentials {
    headers: HeaderMap,
    entity_tag: EntityTag,
}

impl StaticTokenCredentials {
    fn new(token: &str) -> Result<Self> {
        let mut value = HeaderValue::from_str(&format!("Bearer {token}"))
            .context("Invalid GCS access token")?;
        value.set_sensitive(true);
        let mut headers = HeaderMap::new();
        headers.insert(header::AUTHORIZATION, value);
        Ok(Self {
            headers,
            entity_tag: EntityTag::new(),
        })
    }
}

impl CredentialsProvider for StaticTokenCredentials {
    async fn headers(
        &self,
        extensions: Extensions,
    ) -> Result<CacheableResource<HeaderMap>, google_cloud_auth::errors::CredentialsError> {
        if extensions.get::<EntityTag>() == Some(&self.entity_tag) {
            return Ok(CacheableResource::NotModified);
        }
        Ok(CacheableResource::New {
            entity_tag: self.entity_tag.clone(),
            data: self.headers.clone(),
        })
    }
}

impl AppState {
    pub async fn from_env() -> Result<Arc<Self>> {
        let user = env::var("OLANOTE_USER").unwrap_or_else(|_| "kiran".into());
        if user.trim().is_empty() {
            bail!("OLANOTE_USER must not be empty");
        }
        let extension = PathBuf::from(
            env::var("SQLITE_SYNC_EXTENSION")
                .context("Set SQLITE_SYNC_EXTENSION to the native cloudsync library")?,
        );
        let emulator = env::var("STORAGE_EMULATOR_HOST")
            .ok()
            .filter(|host| !host.is_empty());
        let token = env::var("GCS_ACCESS_TOKEN")
            .ok()
            .filter(|token| !token.is_empty());
        let mut builder = Storage::builder()
            .with_connect_timeout(Duration::from_secs(30))
            .with_read_timeout(Duration::from_secs(30))
            .with_grpc_subchannel_count(1);
        if let Some(endpoint) = &emulator {
            // The fake GCS server drops the port from resumable upload URLs.
            builder = builder
                .with_endpoint(endpoint)
                .with_resumable_upload_threshold(usize::MAX);
        }
        if let Some(token) = token {
            builder = builder.with_credentials(StaticTokenCredentials::new(&token)?);
        } else if emulator.is_some() {
            builder = builder.with_credentials(credentials::anonymous::Builder::new().build());
        }
        // In production the SDK obtains and refreshes application default credentials.
        let storage = builder
            .build()
            .await
            .context("Initialize Google Cloud Storage client")?;
        let bucket = env::var("GCS_BUCKET").unwrap_or_else(|_| "selfhostzero".into());
        Ok(Arc::new(Self {
            storage,
            bucket: format!("projects/_/buckets/{bucket}"),
            extension,
            user,
            lock: Mutex::new(()),
        }))
    }

    pub async fn download_database(&self, username: &str) -> Result<DatabaseObject> {
        let mut response = match self
            .storage
            .read_object(&self.bucket, database_object(username))
            .send()
            .await
        {
            Ok(response) => response,
            Err(error) if error.http_status_code() == Some(404) => {
                return Ok(DatabaseObject {
                    generation: 0,
                    bytes: None,
                });
            }
            Err(error) => return Err(error.into()),
        };
        let generation = response.object().generation;
        if generation <= 0 {
            bail!("GCS returned an invalid object generation");
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.next().await.transpose()? {
            bytes.extend_from_slice(&chunk);
        }
        Ok(DatabaseObject {
            generation,
            bytes: Some(bytes),
        })
    }

    pub async fn upload_database(
        &self,
        username: &str,
        generation: i64,
        file: Vec<u8>,
    ) -> Result<()> {
        self.storage
            .write_object(&self.bucket, database_object(username), Bytes::from(file))
            .set_if_generation_match(generation)
            .set_content_type("application/octet-stream")
            // Buffered uploads compute checksums before sending the multipart body.
            .send_buffered()
            .await?;
        Ok(())
    }
}

fn database_object(username: &str) -> String {
    format!("user/{username}/apps/olanote/olanote.sqlite3")
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Json, Router,
        extract::{Path, Query, State},
        http::StatusCode,
        response::IntoResponse,
        routing::{get, post},
    };
    use serde_json::json;
    use std::{
        collections::HashMap,
        sync::atomic::{AtomicUsize, Ordering},
    };

    #[tokio::test]
    async fn sdk_authenticates_and_preserves_generation_preconditions() -> Result<()> {
        let token_requests = Arc::new(AtomicUsize::new(0));
        let mock = Router::new()
            .route(
                "/computeMetadata/v1/instance/service-accounts/default/token",
                get(
                    |State(count): State<Arc<AtomicUsize>>, headers: HeaderMap| async move {
                        assert_eq!(headers["metadata-flavor"], "Google");
                        count.fetch_add(1, Ordering::SeqCst);
                        (
                            [("metadata-flavor", "Google")],
                            Json(json!({
                                "access_token": "test-token",
                                "expires_in": 3600,
                                "token_type": "Bearer"
                            })),
                        )
                    },
                ),
            )
            .route(
                "/storage/v1/b/selfhostzero/o/{object}",
                get(
                    |headers: HeaderMap,
                     Path(object): Path<String>,
                     Query(query): Query<HashMap<String, String>>| async move {
                        assert_eq!(headers["authorization"], "Bearer test-token");
                        assert_eq!(query["alt"], "media");
                        if object == database_object("missing") {
                            return StatusCode::NOT_FOUND.into_response();
                        }
                        assert_eq!(object, database_object("kiran"));
                        ([("x-goog-generation", "123")], b"database".as_slice()).into_response()
                    },
                ),
            )
            .route(
                "/upload/storage/v1/b/selfhostzero/o",
                post(
                    |headers: HeaderMap,
                     Query(query): Query<HashMap<String, String>>,
                     body: Bytes| async move {
                        assert_eq!(headers["authorization"], "Bearer test-token");
                        assert_eq!(query["name"], database_object("kiran"));
                        assert_eq!(query["ifGenerationMatch"], "123");
                        assert!(
                            body.windows(b"updated".len())
                                .any(|part| part == b"updated")
                        );
                        Json(json!({
                            "name": database_object("kiran"),
                            "bucket": "selfhostzero",
                            "generation": "124"
                        }))
                    },
                ),
            )
            .with_state(token_requests.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let endpoint = format!("http://{}", listener.local_addr()?);
        let server = tokio::spawn(async move { axum::serve(listener, mock).await });
        let storage = Storage::builder()
            .with_endpoint(&endpoint)
            .with_credentials(
                credentials::mds::Builder::default()
                    .with_endpoint(&endpoint)
                    .with_universe_domain("googleapis.com")
                    .build()?,
            )
            .build()
            .await?;
        let state = AppState {
            storage,
            bucket: "projects/_/buckets/selfhostzero".into(),
            extension: PathBuf::new(),
            user: "kiran".into(),
            lock: Mutex::new(()),
        };
        let downloaded = state.download_database("kiran").await?;
        assert_eq!(downloaded.generation, 123);
        assert_eq!(downloaded.bytes.as_deref(), Some(b"database".as_slice()));
        state
            .upload_database("kiran", downloaded.generation, b"updated".to_vec())
            .await?;
        let missing = state.download_database("missing").await?;
        assert_eq!(missing.generation, 0);
        assert!(missing.bytes.is_none());
        assert_eq!(token_requests.load(Ordering::SeqCst), 1);
        server.abort();
        Ok(())
    }

    #[tokio::test]
    async fn explicit_token_credentials() -> Result<()> {
        let credentials = StaticTokenCredentials::new("explicit-token")?;
        let CacheableResource::New { data, entity_tag } =
            credentials.headers(Extensions::new()).await?
        else {
            bail!("Expected authorization header");
        };
        assert_eq!(data[header::AUTHORIZATION], "Bearer explicit-token");
        assert!(data[header::AUTHORIZATION].is_sensitive());
        let mut extensions = Extensions::new();
        extensions.insert(entity_tag);
        assert!(matches!(
            credentials.headers(extensions).await?,
            CacheableResource::NotModified
        ));
        Ok(())
    }
}
