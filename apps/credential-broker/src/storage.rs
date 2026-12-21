use crate::{ApiError, ApiResult, Broker, internal, required};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    env,
    error::Error,
    sync::Arc,
    time::{Duration, Instant},
};
use time::{OffsetDateTime, macros::format_description};
use tokio::sync::Mutex;

const ENCODE: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');
const DEFAULT_URL_SECONDS: i64 = 30 * 60;
const MAX_URL_SECONDS: i64 = 7 * 24 * 60 * 60;
const BAD_REQUEST: ApiError = ApiError(StatusCode::BAD_REQUEST, "Invalid storage request");
const NOT_FOUND: ApiError = ApiError(StatusCode::NOT_FOUND, "Storage object is missing");
const UNAVAILABLE: ApiError = ApiError(StatusCode::BAD_GATEWAY, "Storage is unavailable");

pub struct Storage {
    http: Client,
    bucket: String,
    url_seconds: i64,
    backend: Backend,
}

enum Backend {
    Emulator {
        internal: Url,
        public: Url,
    },
    Gcs {
        signer: String,
        token: Mutex<Option<(String, Instant)>>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ObjectMetadata {
    generation: String,
    crc32c: String,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "UPPERCASE")]
enum Method {
    Get,
    Put,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Presign {
    method: Method,
    key: String,
    expected_generation: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ticket {
    url: String,
    headers: BTreeMap<String, String>,
    expires_at: i64,
}

fn encode(value: &str) -> String {
    utf8_percent_encode(value, ENCODE).to_string()
}

fn object_path(key: &str) -> String {
    key.split('/').map(encode).collect::<Vec<_>>().join("/")
}

fn valid_key(key: &str) -> bool {
    if key == "manifest.json" {
        return true;
    }
    if let Some(version) = key
        .strip_prefix("snapshots/")
        .and_then(|key| key.strip_suffix(".sqlite.gz"))
    {
        return (8..=16).contains(&version.len())
            && version.bytes().all(|byte| byte.is_ascii_digit());
    }
    key.strip_prefix("changesets/")
        .and_then(|key| key.strip_suffix(".bin.gz"))
        .is_some_and(|id| {
            id.len() == 36
                && id.bytes().enumerate().all(|(index, byte)| {
                    if matches!(index, 8 | 13 | 18 | 23) {
                        byte == b'-'
                    } else {
                        byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
                    }
                })
        })
}

impl Storage {
    pub fn new() -> Result<Self, Box<dyn Error>> {
        let bucket = env::var("GCS_BUCKET").unwrap_or_else(|_| "app-storage".to_owned());
        let url_seconds = match env::var("GCS_SIGNED_URL_TTL_SECONDS") {
            Ok(value) => value.parse::<i64>()?,
            Err(env::VarError::NotPresent) => DEFAULT_URL_SECONDS,
            Err(error) => return Err(error.into()),
        };
        if !(1..=MAX_URL_SECONDS).contains(&url_seconds) {
            return Err("GCS_SIGNED_URL_TTL_SECONDS must be between 1 and 604800".into());
        }
        if bucket.len() < 3
            || bucket.len() > 63
            || !bucket
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        {
            return Err("Invalid GCS_BUCKET".into());
        }
        let backend = if let Ok(host) = env::var("GCS_EMULATOR_INTERNAL_URL") {
            let internal = Url::parse(&host)?;
            let public = Url::parse(&required("GCS_EMULATOR_PUBLIC_URL")?)?;
            for url in [&internal, &public] {
                if !matches!(url.scheme(), "http" | "https")
                    || url.origin().ascii_serialization() != url.as_str().trim_end_matches('/')
                {
                    return Err("Emulator URLs must be exact HTTP(S) origins".into());
                }
            }
            Backend::Emulator { internal, public }
        } else {
            Backend::Gcs {
                signer: required("GCS_SIGNER_EMAIL")?,
                token: Mutex::new(None),
            }
        };
        Ok(Self {
            http: Client::builder()
                .timeout(Duration::from_secs(10))
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
            bucket,
            url_seconds,
            backend,
        })
    }

    pub fn namespace(&self, prefix: &str) -> String {
        format!("gcs://{}/{}", self.bucket, prefix)
    }

    pub fn is_emulator(&self) -> bool {
        matches!(self.backend, Backend::Emulator { .. })
    }

    pub async fn initialize(&self, project: &str) -> Result<(), Box<dyn Error>> {
        let Backend::Emulator { internal, .. } = &self.backend else {
            return Ok(());
        };
        for _ in 0..30 {
            if let Ok(response) = self
                .http
                .post(internal.join("/storage/v1/b")?)
                .query(&[("project", project)])
                .json(&serde_json::json!({ "name": self.bucket }))
                .send()
                .await
                && (response.status().is_success() || response.status() == StatusCode::CONFLICT)
            {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        Err("Could not initialize the emulator bucket".into())
    }

    async fn emulator_metadata(&self, emulator: &Url, key: &str) -> ApiResult<ObjectMetadata> {
        let origin = emulator.as_str().trim_end_matches('/');
        let url = format!("{origin}/storage/v1/b/{}/o/{}", self.bucket, encode(key));
        let response = self
            .http
            .get(url)
            .query(&[("fields", "generation,crc32c")])
            .send()
            .await
            .map_err(internal)?;
        if response.status() == StatusCode::NOT_FOUND {
            return Err(NOT_FOUND);
        }
        if !response.status().is_success() {
            tracing::warn!(status = %response.status(), "storage metadata request failed");
            return Err(UNAVAILABLE);
        }
        response.json().await.map_err(internal)
    }

    async fn access_token(&self, cache: &Mutex<Option<(String, Instant)>>) -> ApiResult<String> {
        #[derive(Deserialize)]
        struct AccessToken {
            access_token: String,
            expires_in: u64,
        }
        let mut cached = cache.lock().await;
        if let Some((token, expires)) = cached.as_ref()
            && *expires > Instant::now()
        {
            return Ok(token.clone());
        }
        let response = self.http.get("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token")
            .header("Metadata-Flavor", "Google").send().await.map_err(internal)?
            .error_for_status().map_err(internal)?.json::<AccessToken>().await.map_err(internal)?;
        *cached = Some((
            response.access_token.clone(),
            Instant::now() + Duration::from_secs(response.expires_in.saturating_sub(60)),
        ));
        Ok(response.access_token)
    }

    async fn sign(
        &self,
        signer: &str,
        token: &str,
        input: SigningRequest<'_>,
    ) -> ApiResult<String> {
        let SigningRequest {
            method,
            path,
            headers,
            now,
        } = input;
        let timestamp = now
            .format(format_description!(
                "[year][month][day]T[hour][minute][second]Z"
            ))
            .map_err(internal)?;
        let scope = format!("{}/auto/storage/goog4_request", &timestamp[..8]);
        let signed_headers = headers.keys().copied().collect::<Vec<_>>().join(";");
        let canonical_headers = headers
            .iter()
            .map(|(key, value)| format!("{key}:{value}\n"))
            .collect::<String>();
        let query = BTreeMap::from([
            ("X-Goog-Algorithm", "GOOG4-RSA-SHA256".to_owned()),
            ("X-Goog-Credential", format!("{signer}/{scope}")),
            ("X-Goog-Date", timestamp.clone()),
            ("X-Goog-Expires", self.url_seconds.to_string()),
            ("X-Goog-SignedHeaders", signed_headers.clone()),
        ]);
        let query = query
            .iter()
            .map(|(key, value)| format!("{}={}", encode(key), encode(value)))
            .collect::<Vec<_>>()
            .join("&");
        let method = if *method == Method::Put { "PUT" } else { "GET" };
        let canonical = format!(
            "{method}\n{path}\n{query}\n{canonical_headers}\n{signed_headers}\nUNSIGNED-PAYLOAD"
        );
        let payload = format!(
            "GOOG4-RSA-SHA256\n{timestamp}\n{scope}\n{}",
            hex::encode(Sha256::digest(canonical))
        );
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Signature {
            signed_blob: String,
        }
        let url = format!(
            "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/{}:signBlob",
            encode(signer)
        );
        let signature = self
            .http
            .post(url)
            .bearer_auth(token)
            .json(&serde_json::json!({ "payload": STANDARD.encode(payload) }))
            .send()
            .await
            .map_err(internal)?
            .error_for_status()
            .map_err(internal)?
            .json::<Signature>()
            .await
            .map_err(internal)?;
        let hex = hex::encode(STANDARD.decode(signature.signed_blob).map_err(internal)?);
        Ok(format!(
            "https://storage.googleapis.com{path}?{query}&X-Goog-Signature={hex}"
        ))
    }
}

struct SigningRequest<'a> {
    method: &'a Method,
    path: &'a str,
    headers: &'a BTreeMap<&'static str, String>,
    now: OffsetDateTime,
}

// The emulator does not expose object metadata headers through browser CORS.
// Read the metadata and the matching generation through the same-origin broker.
pub async fn emulator_manifest(
    State(broker): State<Arc<Broker>>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let storage = &broker.storage;
    let Backend::Emulator {
        internal: emulator, ..
    } = &storage.backend
    else {
        return Err(NOT_FOUND);
    };
    broker.auth.authorize(&headers)?;
    let key = format!("{}/manifest.json", broker.namespace.object_prefix());
    let metadata = storage.emulator_metadata(emulator, &key).await?;
    let url = emulator
        .join(&format!(
            "/download/storage/v1/b/{}/o/{}",
            storage.bucket,
            encode(&key)
        ))
        .map_err(internal)?;
    let download = storage
        .http
        .get(url)
        .query(&[("generation", &metadata.generation)])
        .send()
        .await
        .map_err(internal)?;
    if matches!(
        download.status(),
        StatusCode::NOT_FOUND | StatusCode::PRECONDITION_FAILED
    ) {
        return Err(ApiError(
            StatusCode::PRECONDITION_FAILED,
            "Manifest changed during download",
        ));
    }
    if !download.status().is_success() {
        return Err(UNAVAILABLE);
    }
    let bytes = download.bytes().await.map_err(internal)?;
    let mut response = bytes.into_response();
    let headers = response.headers_mut();
    headers.insert("content-type", HeaderValue::from_static("application/json"));
    headers.insert(
        "x-goog-generation",
        HeaderValue::from_str(&metadata.generation).map_err(internal)?,
    );
    headers.insert(
        "x-goog-hash",
        HeaderValue::from_str(&format!("crc32c={}", metadata.crc32c)).map_err(internal)?,
    );
    Ok(response)
}

pub async fn presign(
    State(broker): State<Arc<Broker>>,
    headers: HeaderMap,
    Json(request): Json<Presign>,
) -> ApiResult<Json<Ticket>> {
    broker.check_origin(&headers)?;
    broker.auth.authorize(&headers)?;
    if !valid_key(&request.key) {
        return Err(BAD_REQUEST);
    }
    let manifest = request.key == "manifest.json";
    let put = request.method == Method::Put;
    let condition = match (put, manifest, request.expected_generation.as_deref()) {
        (true, true, Some(value))
            if value
                .parse::<u64>()
                .is_ok_and(|number| number.to_string() == value) =>
        {
            Some(value)
        }
        (true, false, None) => Some("0"),
        (false, _, None) => None,
        _ => return Err(BAD_REQUEST),
    };
    let storage = &broker.storage;
    let key = format!("{}/{}", broker.namespace.object_prefix(), request.key);
    let now = OffsetDateTime::now_utc();
    let mut required_headers = BTreeMap::new();
    if put {
        required_headers.insert(
            "content-type",
            if manifest {
                "application/json"
            } else {
                "application/gzip"
            }
            .to_owned(),
        );
    }
    let url = match &storage.backend {
        Backend::Emulator { public, .. } => {
            if manifest && !put {
                "/storage/emulator/manifest".to_owned()
            } else if let Some(condition) = condition {
                let mut url = public
                    .join(&format!("/{}/{}", storage.bucket, object_path(&key)))
                    .map_err(internal)?;
                url.query_pairs_mut()
                    .append_pair("uploadType", "media")
                    .append_pair("name", &key)
                    .append_pair("ifGenerationMatch", condition);
                url.to_string()
            } else {
                public
                    .join(&format!(
                        "/download/storage/v1/b/{}/o/{}",
                        storage.bucket,
                        encode(&key)
                    ))
                    .map_err(internal)?
                    .to_string()
            }
        }
        Backend::Gcs { signer, token } => {
            let token = storage.access_token(token).await?;
            if let Some(condition) = condition {
                required_headers.insert("x-goog-if-generation-match", condition.to_owned());
            }
            if manifest && put {
                required_headers.insert("cache-control", "private, no-store".to_owned());
            }
            let mut signed_headers = required_headers.clone();
            signed_headers.insert("host", "storage.googleapis.com".to_owned());
            let path = format!("/{}/{}", storage.bucket, object_path(&key));
            storage
                .sign(
                    signer,
                    &token,
                    SigningRequest {
                        method: &request.method,
                        path: &path,
                        headers: &signed_headers,
                        now,
                    },
                )
                .await?
        }
    };
    Ok(Json(Ticket {
        url,
        headers: required_headers
            .into_iter()
            .map(|(key, value)| (key.to_owned(), value))
            .collect(),
        expires_at: now.unix_timestamp() + storage.url_seconds,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_signing_to_workspace_object_types() {
        assert!(valid_key("manifest.json"));
        assert!(valid_key("snapshots/00000100.sqlite.gz"));
        assert!(valid_key(
            "changesets/24e79de2-4dca-46d0-a5da-cad71baf49b6.bin.gz"
        ));
        for key in [
            "../manifest.json",
            "snapshots/../../manifest.json",
            "changesets/x.bin.gz",
            "manifest.json?generation=1",
        ] {
            assert!(!valid_key(key), "{key}");
        }
    }
}
