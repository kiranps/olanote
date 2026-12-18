use crate::{ApiError, ApiResult, Broker, internal};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, header},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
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
    token_scope: [u8; 32],
    db: Mutex<Connection>,
    attempts: Mutex<(Instant, u32)>,
}

impl Auth {
    pub fn new(username: &str, password: &str, path: &str, scope: &str) -> rusqlite::Result<Self> {
        let mut db = Connection::open(path)?;
        db.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS tokens (
                hash BLOB PRIMARY KEY, kind INTEGER NOT NULL, expires INTEGER NOT NULL,
                remember INTEGER NOT NULL DEFAULT 1, family BLOB
             ) STRICT;",
        )?;
        let tx = db.transaction()?;
        let columns = {
            let mut statement = tx.prepare("PRAGMA table_info(tokens)")?;
            statement
                .query_map([], |row| row.get::<_, String>(1))?
                .collect::<Result<Vec<_>, _>>()?
        };
        if !columns.iter().any(|column| column == "remember") {
            tx.execute_batch("ALTER TABLE tokens ADD COLUMN remember INTEGER NOT NULL DEFAULT 1")?;
        }
        if !columns.iter().any(|column| column == "family") {
            tx.execute_batch("ALTER TABLE tokens ADD COLUMN family BLOB")?;
        }
        tx.commit()?;
        Ok(Self {
            username: hash(username),
            password: hash(password),
            token_scope: hash(scope),
            db: Mutex::new(db),
            attempts: Mutex::new((Instant::now(), 0)),
        })
    }

    fn check_credentials(&self, credentials: &Credentials) -> ApiResult<()> {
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

    fn token_hash(&self, token: &str) -> [u8; 32] {
        let mut digest = Sha256::new();
        digest.update(self.token_scope);
        digest.update(token.as_bytes());
        digest.finalize().into()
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
                params![
                    self.token_hash(token),
                    OffsetDateTime::now_utc().unix_timestamp()
                ],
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

fn random_bytes() -> ApiResult<[u8; 32]> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(internal)?;
    Ok(bytes)
}

fn new_token(
    auth: &Auth,
    tx: &Transaction<'_>,
    kind: i32,
    expires: i64,
    remember: bool,
    family: &[u8],
) -> ApiResult<String> {
    let token = URL_SAFE_NO_PAD.encode(random_bytes()?);
    tx.execute(
        "INSERT INTO tokens(hash, kind, expires, remember, family) VALUES (?, ?, ?, ?, ?)",
        params![auth.token_hash(&token), kind, expires, remember, family],
    )
    .map_err(internal)?;
    Ok(token)
}

fn revoke(auth: &Auth, tx: &Transaction<'_>, token: &str) -> ApiResult<()> {
    let hash = auth.token_hash(token);
    let family: Option<Option<Vec<u8>>> = tx
        .query_row(
            "SELECT family FROM tokens WHERE hash = ? AND kind = 1",
            [hash],
            |row| row.get(0),
        )
        .optional()
        .map_err(internal)?;
    if let Some(Some(family)) = family {
        tx.execute("DELETE FROM tokens WHERE family = ?", [family])
            .map_err(internal)?;
    } else {
        tx.execute("DELETE FROM tokens WHERE hash = ? AND kind = 1", [hash])
            .map_err(internal)?;
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct Credentials {
    username: String,
    password: String,
    #[serde(default)]
    remember: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    username: String,
    app_name: String,
    database_name: String,
    storage_namespace: String,
    access_token: String,
    expires_at: i64,
    remember: bool,
}

enum SessionRequest<'a> {
    Login {
        remember: bool,
        previous: Option<&'a str>,
    },
    Refresh(&'a str),
}

fn cookie_token<'a>(broker: &Broker, headers: &'a HeaderMap) -> Option<&'a str> {
    let cookie_prefix = format!("{}=", broker.namespace.refresh_cookie_name());
    headers
        .get(header::COOKIE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| {
            value
                .split(';')
                .find_map(|cookie| cookie.trim().strip_prefix(&cookie_prefix))
        })
}

fn append_cookie(
    headers: &mut HeaderMap,
    broker: &Broker,
    token: &str,
    path: &str,
    max_age: Option<i64>,
) -> ApiResult<()> {
    let secure = if broker.secure_cookie { "; Secure" } else { "" };
    let age = max_age
        .map(|seconds| format!("; Max-Age={seconds}"))
        .unwrap_or_default();
    let cookie = format!(
        "{}={token}{age}; Path={path}; HttpOnly; SameSite=Strict{secure}",
        broker.namespace.refresh_cookie_name()
    );
    headers.append(
        header::SET_COOKIE,
        HeaderValue::from_str(&cookie).map_err(internal)?,
    );
    Ok(())
}

fn issue(broker: &Broker, request: SessionRequest<'_>) -> ApiResult<(HeaderMap, Json<Session>)> {
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let mut db = broker.auth.db.lock().map_err(internal)?;
    let tx = db.transaction().map_err(internal)?;
    tx.execute("DELETE FROM tokens WHERE expires <= ?", [now])
        .map_err(internal)?;

    let (remember, family) = match request {
        SessionRequest::Login { remember, previous } => {
            if let Some(token) = previous {
                revoke(&broker.auth, &tx, token)?;
            }
            (remember, random_bytes()?.to_vec())
        }
        SessionRequest::Refresh(token) => {
            let hash = broker.auth.token_hash(token);
            let (remember, family): (bool, Option<Vec<u8>>) = tx
                .query_row(
                    "SELECT remember, family FROM tokens WHERE hash = ? AND kind = 1",
                    [hash],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(internal)?
                .ok_or(UNAUTHORIZED)?;
            tx.execute("DELETE FROM tokens WHERE hash = ?", [hash])
                .map_err(internal)?;
            (
                remember,
                match family {
                    Some(family) => family,
                    None => random_bytes()?.to_vec(),
                },
            )
        }
    };

    let expires_at = now + ACCESS_SECONDS;
    let access_token = new_token(&broker.auth, &tx, 0, expires_at, remember, &family)?;
    let refresh_token = new_token(
        &broker.auth,
        &tx,
        1,
        now + REFRESH_SECONDS,
        remember,
        &family,
    )?;
    tx.commit().map_err(internal)?;
    let mut headers = HeaderMap::new();
    // Expire the cookie at its original path when upgrading older sessions.
    append_cookie(&mut headers, broker, "", "/auth/refresh", Some(0))?;
    append_cookie(
        &mut headers,
        broker,
        &refresh_token,
        "/auth",
        remember.then_some(REFRESH_SECONDS),
    )?;
    Ok((
        headers,
        Json(Session {
            username: broker.namespace.username.clone(),
            app_name: broker.namespace.app_name.clone(),
            database_name: broker.namespace.database_name.clone(),
            storage_namespace: broker.storage.namespace(&broker.namespace.object_prefix()),
            access_token,
            expires_at,
            remember,
        }),
    ))
}

pub async fn login(
    State(broker): State<Arc<Broker>>,
    headers: HeaderMap,
    Json(credentials): Json<Credentials>,
) -> ApiResult<(HeaderMap, Json<Session>)> {
    broker.check_origin(&headers)?;
    broker.auth.check_credentials(&credentials)?;
    issue(
        &broker,
        SessionRequest::Login {
            remember: credentials.remember,
            previous: cookie_token(&broker, &headers),
        },
    )
}

pub async fn refresh(
    State(broker): State<Arc<Broker>>,
    headers: HeaderMap,
) -> ApiResult<(HeaderMap, Json<Session>)> {
    broker.check_origin(&headers)?;
    let token = cookie_token(&broker, &headers).ok_or(UNAUTHORIZED)?;
    issue(&broker, SessionRequest::Refresh(token))
}

pub async fn logout(
    State(broker): State<Arc<Broker>>,
    headers: HeaderMap,
) -> ApiResult<(HeaderMap, StatusCode)> {
    broker.check_origin(&headers)?;
    if let Some(token) = cookie_token(&broker, &headers) {
        let mut db = broker.auth.db.lock().map_err(internal)?;
        let tx = db.transaction().map_err(internal)?;
        revoke(&broker.auth, &tx, token)?;
        tx.commit().map_err(internal)?;
    }
    let mut response = HeaderMap::new();
    append_cookie(&mut response, &broker, "", "/auth/refresh", Some(0))?;
    append_cookie(&mut response, &broker, "", "/auth", Some(0))?;
    Ok((response, StatusCode::NO_CONTENT))
}
