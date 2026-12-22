mod auth;
mod storage;

use axum::{
    Router,
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use std::{env, error::Error, sync::Arc};
use tower_http::cors::CorsLayer;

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
    namespace: DatabaseNamespace,
}

struct DatabaseNamespace {
    username: String,
    app_name: String,
    database_name: String,
}

impl DatabaseNamespace {
    fn object_prefix(&self) -> String {
        format!(
            "users/{}/{}/{}",
            self.username, self.app_name, self.database_name
        )
    }

    fn refresh_cookie_name(&self) -> String {
        format!("{}_{}_refresh", self.app_name, self.database_name)
    }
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

fn identifier(name: &str, value: String) -> Result<String, Box<dyn Error>> {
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
    let username = identifier("AUTH_USERNAME", required("AUTH_USERNAME")?)?;
    let app_name = identifier(
        "APP_NAME",
        env::var("APP_NAME").unwrap_or_else(|_| "olanote".to_owned()),
    )?;
    let database_name = identifier(
        "DATABASE_NAME",
        env::var("DATABASE_NAME").unwrap_or_else(|_| "workspace".to_owned()),
    )?;
    let namespace = DatabaseNamespace {
        username,
        app_name,
        database_name,
    };
    let scope = storage.namespace(&namespace.object_prefix());
    let broker = Arc::new(Broker {
        auth: auth::Auth::new(
            &namespace.username,
            &required("AUTH_PASSWORD")?,
            &env::var("AUTH_DB_PATH").unwrap_or_else(|_| "auth.sqlite3".to_owned()),
            &scope,
        )?,
        storage,
        origin,
        secure_cookie,
        namespace,
    });
    broker
        .storage
        .initialize(&broker.namespace.app_name)
        .await?;
    let cors = CorsLayer::new()
        .allow_origin(HeaderValue::from_str(&broker.origin)?)
        .allow_methods([Method::GET, Method::POST])
        .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION])
        .allow_credentials(true);
    let app = Router::new()
        .route("/health", get(|| async { StatusCode::NO_CONTENT }))
        .route("/auth/login", post(auth::login))
        .route("/auth/refresh", post(auth::refresh))
        .route("/auth/logout", post(auth::logout))
        .route("/storage/presign", post(storage::presign))
        .layer(axum::extract::DefaultBodyLimit::max(4096))
        .layer(cors)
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
