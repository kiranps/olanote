use crate::{ApiError, ApiResult, Broker, internal};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, header},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{Connection, Transaction, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use time::OffsetDateTime;

const ACCESS_SECONDS: i64 = 15 * 60;
const REFRESH_SECONDS: i64 = 7 * 24 * 60 * 60;
const UNAUTHORIZED: ApiError = ApiError(StatusCode::UNAUTHORIZED, "Authentication required");

pub struct Auth {
    username: [u8; 32],
    password: [u8; 32],
    db: Mutex<Connection>,
    attempts: Mutex<(Instant, u32)>,
}

impl Auth {
    pub fn new(username: &str, password: &str, path: &str) -> rusqlite::Result<Self> {
        let db = Connection::open(path)?;
        db.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS tokens (
                hash BLOB PRIMARY KEY, kind INTEGER NOT NULL, expires INTEGER NOT NULL
             ) STRICT;",
        )?;
        Ok(Self {
            username: hash(username),
            password: hash(password),
            db: Mutex::new(db),
            attempts: Mutex::new((Instant::now(), 0)),
        })
    }

    fn check_credentials(&self, credentials: Credentials) -> ApiResult<()> {
        let mut attempts = self.attempts.lock().map_err(internal)?;
        if attempts.0.elapsed() >= Duration::from_secs(60) {
            *attempts = (Instant::now(), 0);
        }
        if attempts.1 >= 30 {
            return Err(ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "Try again in a minute",
            ));
        }
        if !bool::from(
            self.username.ct_eq(&hash(&credentials.username))
                & self.password.ct_eq(&hash(&credentials.password)),
        ) {
            attempts.1 += 1;
            return Err(UNAUTHORIZED);
        }
        Ok(())
    }

    pub fn authorize(&self, headers: &HeaderMap) -> ApiResult<()> {
        let token = headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .ok_or(UNAUTHORIZED)?;
        let db = self.db.lock().map_err(internal)?;
        let valid: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM tokens WHERE hash = ? AND kind = 0 AND expires > ?)",
                params![hash(token), OffsetDateTime::now_utc().unix_timestamp()],
                |row| row.get(0),
            )
            .map_err(internal)?;
        if !valid {
            return Err(UNAUTHORIZED);
        }
        Ok(())
    }
}

fn hash(value: &str) -> [u8; 32] {
    Sha256::digest(value.as_bytes()).into()
}

fn new_token(tx: &Transaction<'_>, kind: i32, expires: i64) -> ApiResult<String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(internal)?;
    let token = URL_SAFE_NO_PAD.encode(bytes);
    tx.execute(
        "INSERT INTO tokens VALUES (?, ?, ?)",
        params![hash(&token), kind, expires],
    )
    .map_err(internal)?;
    Ok(token)
}

#[derive(Deserialize)]
pub struct Credentials {
    username: String,
    password: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    user_id: String,
    workspace_id: String,
    access_token: String,
    expires_at: i64,
}

fn issue(broker: &Broker, previous: Option<&str>) -> ApiResult<(HeaderMap, Json<Session>)> {
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let mut db = broker.auth.db.lock().map_err(internal)?;
    let tx = db.transaction().map_err(internal)?;
    tx.execute("DELETE FROM tokens WHERE expires <= ?", [now])
        .map_err(internal)?;
    if let Some(token) = previous {
        let consumed = tx
            .execute(
                "DELETE FROM tokens WHERE hash = ? AND kind = 1",
                [hash(token)],
            )
            .map_err(internal)?;
        if consumed != 1 {
            return Err(UNAUTHORIZED);
        }
    }
    let expires_at = now + ACCESS_SECONDS;
    let access_token = new_token(&tx, 0, expires_at)?;
    let refresh_token = new_token(&tx, 1, now + REFRESH_SECONDS)?;
    tx.commit().map_err(internal)?;
    let secure = if broker.secure_cookie { "; Secure" } else { "" };
    let cookie = format!(
        "olanote_refresh={refresh_token}; Max-Age={REFRESH_SECONDS}; Path=/auth/refresh; HttpOnly; SameSite=Strict{secure}"
    );
    let mut headers = HeaderMap::new();
    headers.insert(
        header::SET_COOKIE,
        HeaderValue::from_str(&cookie).map_err(internal)?,
    );
    Ok((
        headers,
        Json(Session {
            user_id: broker.user_id.clone(),
            workspace_id: broker.workspace_id.clone(),
            access_token,
            expires_at,
        }),
    ))
}

pub async fn login(
    State(broker): State<Arc<Broker>>,
    headers: HeaderMap,
    Json(credentials): Json<Credentials>,
) -> ApiResult<(HeaderMap, Json<Session>)> {
    broker.check_origin(&headers)?;
    broker.auth.check_credentials(credentials)?;
    issue(&broker, None)
}

pub async fn refresh(
    State(broker): State<Arc<Broker>>,
    headers: HeaderMap,
) -> ApiResult<(HeaderMap, Json<Session>)> {
    broker.check_origin(&headers)?;
    let token = headers
        .get(header::COOKIE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| {
            value
                .split(';')
                .find_map(|cookie| cookie.trim().strip_prefix("olanote_refresh="))
        })
        .ok_or(UNAUTHORIZED)?;
    issue(&broker, Some(token))
}
