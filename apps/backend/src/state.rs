use anyhow::{Context, Result, bail};
use reqwest::Method;
use serde::Deserialize;
use std::{env, path::PathBuf, sync::Arc};
use tokio::sync::Mutex;

pub struct AppState {
    http: reqwest::Client,
    gcs: String,
    bucket: String,
    token: Option<String>,
    pub extension: PathBuf,
    pub user: String,
    pub lock: Mutex<()>,
}

pub struct DatabaseObject {
    pub generation: String,
    pub bytes: Option<Vec<u8>>,
}

#[derive(Deserialize)]
struct ObjectMetadata {
    generation: String,
}

impl AppState {
    pub fn from_env() -> Result<Arc<Self>> {
        let user = env::var("OLANOTE_USER").unwrap_or_else(|_| "kiran".into());
        if user.trim().is_empty() {
            bail!("OLANOTE_USER must not be empty");
        }
        Ok(Arc::new(Self {
            http: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(30))
                .build()?,
            gcs: env::var("STORAGE_EMULATOR_HOST")
                .unwrap_or_else(|_| "http://127.0.0.1:4443".into()),
            bucket: env::var("GCS_BUCKET").unwrap_or_else(|_| "app-storage".into()),
            token: env::var("GCS_ACCESS_TOKEN").ok(),
            extension: PathBuf::from(
                env::var("SQLITE_SYNC_EXTENSION")
                    .context("Set SQLITE_SYNC_EXTENSION to the native cloudsync library")?,
            ),
            user,
            lock: Mutex::new(()),
        }))
    }

    pub async fn download_database(&self, username: &str) -> Result<DatabaseObject> {
        let object = database_object(username);
        let url = self.url(&["storage", "v1", "b", &self.bucket, "o", &object])?;
        let response = self.request(Method::GET, url.clone()).send().await?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(DatabaseObject {
                generation: "0".to_owned(),
                bytes: None,
            });
        }
        let metadata: ObjectMetadata = response.error_for_status()?.json().await?;
        let bytes = self
            .request(Method::GET, url)
            .query(&[("alt", "media"), ("generation", &metadata.generation)])
            .send()
            .await?
            .error_for_status()?
            .bytes()
            .await?;
        Ok(DatabaseObject {
            generation: metadata.generation,
            bytes: Some(bytes.to_vec()),
        })
    }

    pub async fn upload_database(
        &self,
        username: &str,
        generation: &str,
        file: Vec<u8>,
    ) -> Result<()> {
        let object = database_object(username);
        let upload = self.url(&["upload", "storage", "v1", "b", &self.bucket, "o"])?;
        self.request(Method::POST, upload)
            .query(&[
                ("uploadType", "media"),
                ("name", object.as_str()),
                ("ifGenerationMatch", generation),
            ])
            .header(
                reqwest::header::CONTENT_TYPE.as_str(),
                "application/octet-stream",
            )
            .body(file)
            .send()
            .await?
            .error_for_status()?;
        Ok(())
    }

    fn request(&self, method: Method, url: reqwest::Url) -> reqwest::RequestBuilder {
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

fn database_object(username: &str) -> String {
    format!("user/{username}/apps/olanote/olanote.sqlite3")
}
