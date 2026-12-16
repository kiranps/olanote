mod auth;
mod storage;

use axum::{
    Router,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use std::{env, error::Error, sync::Arc};

type ApiResult<T> = Result<T, ApiError>;

#[derive(Clone, Copy)]
struct ApiError(StatusCode, &'static str);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut response = (self.0, self.1).into_response();
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        response
    }
}

fn internal(error: impl std::fmt::Display) -> ApiError {
    tracing::error!(%error, "broker operation failed");
    ApiError(StatusCode::INTERNAL_SERVER_ERROR, "Broker operation failed")
}

struct Broker {
    auth: auth::Auth,
    storage: storage::Storage,
    origin: String,
    secure_cookie: bool,
    user_id: String,
    workspace_id: String,
}

impl Broker {
    fn check_origin(&self, headers: &HeaderMap) -> ApiResult<()> {
        if headers
            .get(header::ORIGIN)
            .and_then(|value| value.to_str().ok())
            == Some(self.origin.as_str())
        {
            Ok(())
        } else {
            Err(ApiError(StatusCode::FORBIDDEN, "Invalid request origin"))
        }
    }
}

fn required(name: &str) -> Result<String, Box<dyn Error>> {
    let value = env::var(name)?;
    if value.is_empty() {
        return Err(format!("{name} must be set").into());
    }
    Ok(value)
}

fn identifier(name: &str, default: &str) -> Result<String, Box<dyn Error>> {
    let value = env::var(name).unwrap_or_else(|_| default.to_owned());
    if value.is_empty()
        || value.len() > 64
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err(format!(
            "{name} must contain 1 to 64 letters, numbers, dashes, or underscores"
        )
        .into());
    }
    Ok(value)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    tracing_subscriber::fmt().with_target(false).init();
    let origin = required("FRONTEND_ORIGIN")?;
    let storage = storage::Storage::new()?;
    let secure_cookie = origin.starts_with("https://");
    if (!storage.is_emulator() && !secure_cookie)
        || reqwest::Url::parse(&origin)?.origin().ascii_serialization() != origin
    {
        return Err("FRONTEND_ORIGIN must be an exact origin and use HTTPS with GCS".into());
    }
    let broker = Arc::new(Broker {
        auth: auth::Auth::new(
            &required("AUTH_USERNAME")?,
            &required("AUTH_PASSWORD")?,
            &env::var("AUTH_DB_PATH").unwrap_or_else(|_| "auth.sqlite3".to_owned()),
        )?,
        storage,
        origin,
        secure_cookie,
        user_id: identifier("AUTH_USER_ID", "owner")?,
        workspace_id: identifier("WORKSPACE_ID", "default")?,
    });
    broker.storage.initialize().await?;
    let app = Router::new()
        .route("/health", get(|| async { StatusCode::NO_CONTENT }))
        .route("/auth/login", post(auth::login))
        .route("/auth/refresh", post(auth::refresh))
        .route("/storage/presign", post(storage::presign))
        .layer(axum::extract::DefaultBodyLimit::max(4096))
        .layer(middleware::from_fn(
            |request: axum::extract::Request, next: middleware::Next| async move {
                let method = request.method().clone();
                let route = request.uri().path().to_owned();
                let mut response = next.run(request).await;
                response
                    .headers_mut()
                    .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
                tracing::info!(%method, %route, status = %response.status(), "request completed");
                response
            },
        ))
        .with_state(broker);
    let address = env::var("BROKER_LISTEN").unwrap_or_else(|_| "0.0.0.0:8080".to_owned());
    let listener = tokio::net::TcpListener::bind(&address).await?;
    tracing::info!(%address, "credential broker listening");
    axum::serve(listener, app).await?;
    Ok(())
}
