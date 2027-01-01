use crate::{
    litestream::{MANIFEST_KEY, object_name, valid_key, valid_username},
    state::AppState,
};
use axum::{
    Json,
    extract::State,
    http::{Method as HttpMethod, StatusCode},
    response::{IntoResponse, Response},
};
use google_cloud_storage::{builder::storage::SignedUrlBuilder, signed_url::UrlStyle};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const SIGNED_URL_TTL_SECONDS: u64 = 15 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum PresignMethod {
    Get,
    Put,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PresignRequest {
    pub username: String,
    pub method: PresignMethod,
    pub key: String,
    pub expected_generation: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresignResponse {
    pub url: String,
    pub headers: BTreeMap<String, String>,
    pub expires_at: i64,
}

fn required_put_headers(request: &PresignRequest) -> Result<BTreeMap<String, String>, &'static str> {
    let manifest = request.key == MANIFEST_KEY;
    let mut headers = BTreeMap::new();
    match (request.method, manifest, request.expected_generation.as_deref()) {
        (PresignMethod::Put, true, Some(generation))
            if generation
                .parse::<u64>()
                .is_ok_and(|number| number.to_string() == generation) =>
        {
            headers.insert("content-type".to_owned(), "application/json".to_owned());
            headers.insert(
                "x-goog-if-generation-match".to_owned(),
                generation.to_owned(),
            );
            Ok(headers)
        }
        (PresignMethod::Put, false, None) => {
            headers.insert("content-type".to_owned(), "application/gzip".to_owned());
            headers.insert("x-goog-if-generation-match".to_owned(), "0".to_owned());
            Ok(headers)
        }
        (PresignMethod::Get, _, None) => Ok(headers),
        _ => Err("Invalid generation precondition for request"),
    }
}

pub async fn presign(
    State(state): State<Arc<AppState>>,
    Json(request): Json<PresignRequest>,
) -> Response {
    if !valid_username(&request.username) || !valid_key(&request.key) {
        return (StatusCode::BAD_REQUEST, "Invalid storage request").into_response();
    }
    let headers = match required_put_headers(&request) {
        Ok(headers) => headers,
        Err(message) => return (StatusCode::BAD_REQUEST, message).into_response(),
    };
    let object = object_name(&request.username, &request.key);
    let http_method = match request.method {
        PresignMethod::Get => HttpMethod::GET,
        PresignMethod::Put => HttpMethod::PUT,
    };
    let mut builder = SignedUrlBuilder::for_object(&state.bucket, &object)
        .with_method(http_method)
        .with_expiration(Duration::from_secs(SIGNED_URL_TTL_SECONDS))
        .with_url_style(UrlStyle::PathStyle);
    if let Some(endpoint) = &state.storage_endpoint {
        builder = builder.with_endpoint(endpoint);
    }
    for (name, value) in &headers {
        builder = builder.with_header(name, value);
    }
    let url = match builder.sign_with(&state.signer).await {
        Ok(url) => url,
        Err(error) => {
            eprintln!("Presign error: {error:#}");
            return (StatusCode::INTERNAL_SERVER_ERROR, "Could not sign storage URL")
                .into_response();
        }
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    Json(PresignResponse {
        url,
        headers,
        expires_at: now + SIGNED_URL_TTL_SECONDS as i64,
    })
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::litestream::{delta_key, snapshot_key};

    #[test]
    fn enforces_litestream_preconditions() {
        let get_manifest = PresignRequest {
            username: "kiran".into(),
            method: PresignMethod::Get,
            key: MANIFEST_KEY.into(),
            expected_generation: None,
        };
        assert_eq!(required_put_headers(&get_manifest).unwrap(), BTreeMap::new());

        let get_with_gen = PresignRequest {
            expected_generation: Some("1".into()),
            ..get_manifest
        };
        assert!(required_put_headers(&get_with_gen).is_err());

        let put_manifest_missing_gen = PresignRequest {
            username: "kiran".into(),
            method: PresignMethod::Put,
            key: MANIFEST_KEY.into(),
            expected_generation: None,
        };
        assert!(required_put_headers(&put_manifest_missing_gen).is_err());

        let put_manifest = PresignRequest {
            expected_generation: Some("42".into()),
            ..put_manifest_missing_gen
        };
        let manifest_headers = required_put_headers(&put_manifest).unwrap();
        assert_eq!(manifest_headers["content-type"], "application/json");
        assert_eq!(manifest_headers["x-goog-if-generation-match"], "42");

        let put_delta = PresignRequest {
            username: "kiran".into(),
            method: PresignMethod::Put,
            key: delta_key(1),
            expected_generation: None,
        };
        let delta_headers = required_put_headers(&put_delta).unwrap();
        assert_eq!(delta_headers["content-type"], "application/gzip");
        assert_eq!(delta_headers["x-goog-if-generation-match"], "0");

        let put_snapshot_with_gen = PresignRequest {
            username: "kiran".into(),
            method: PresignMethod::Put,
            key: snapshot_key(10),
            expected_generation: Some("5".into()),
        };
        assert!(required_put_headers(&put_snapshot_with_gen).is_err());
    }
}
