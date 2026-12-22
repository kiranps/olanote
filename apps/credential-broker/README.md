# Credential Broker

`credential-broker` is a small Rust HTTP service that authenticates a configured user and issues short-lived access to workspace objects in Google Cloud Storage. It also supports the local Cloud Storage emulator. The service keeps authentication tokens in SQLite and returns signed upload or download URLs, so clients do not need storage credentials.

## Requirements

- Rust toolchain compatible with edition 2024
- A Google Cloud Storage bucket for production, or a running GCS emulator for local development
- For production, a workload identity/service account able to sign blobs and access the configured bucket

## Configuration

| Variable | Required | Description |
| --- | --- | --- |
| `FRONTEND_ORIGIN` | Yes | Exact browser origin, such as `https://notes.example.com`. Production GCS requires HTTPS. |
| `AUTH_USERNAME` | Yes | Broker login username (1–64 ASCII letters, digits, `-`, or `_`). |
| `AUTH_PASSWORD` | Yes | Broker login password. |
| `APP_NAME` | No | Namespace component; defaults to `olanote`. |
| `DATABASE_NAME` | No | Namespace component; defaults to `workspace`. |
| `AUTH_DB_PATH` | No | SQLite token database path; defaults to `auth.sqlite3`. The Docker image sets `/data/auth.sqlite3`. |
| `BROKER_LISTEN` | No | Listen address; defaults to `0.0.0.0:8080`. |

Storage configuration is read by the storage backend at startup. For production, configure the bucket and signing service account using the environment expected by the deployment. For local use, configure the emulator endpoint and bucket as required by `src/storage.rs`.

## Run

From this directory:

```sh
cargo run
```

Build a release binary with `cargo build --release --locked`. Build the container with `docker build -t credential-broker .`; it listens on port 8080 and runs as an unprivileged user. Mount persistent storage at `/data` to retain the SQLite token database across container restarts.

The Dockerfile uses persistent Cargo registry and target cache mounts supported by Podman and Docker BuildKit. The first build downloads and compiles dependencies. Subsequent builds reuse compiled dependencies and rebuild the changed Rust code. The caches live in local container build storage, outside the runtime image.

## HTTP API

All responses carry `Cache-Control: no-store`. The service accepts JSON request bodies up to 4 KiB. CORS allows credentialed requests from the exact `FRONTEND_ORIGIN`, with GET and POST methods and the `Content-Type` and `Authorization` request headers. The frontend and broker should use same-site origins for refresh cookies.

| Method and path | Purpose |
| --- | --- |
| `GET /health` | Returns `204 No Content` when the process is running. |
| `POST /auth/login` | Validates the configured credentials and issues access and refresh credentials. |
| `POST /auth/refresh` | Exchanges the refresh cookie for a new access credential. |
| `POST /auth/logout` | Revokes the current refresh session and clears its cookie. |
| `POST /storage/presign` | Authenticated request for a time-limited object upload or download URL. Requires the configured `Origin` header. |

Authentication endpoints use the JSON payloads implemented in `src/auth.rs`. Storage presign requests use `method` (`GET` or `PUT`), `key`, and, for conditional manifest uploads, `expected_generation`. The broker restricts keys to the workspace manifest, snapshots, and changesets; uploads require the matching content type and generation condition. Use the returned URL and headers as provided.

## Security notes

Access tokens expire after 15 minutes and refresh tokens after 7 days. Login attempts are rate limited in memory. Tokens are stored as hashes in SQLite, and storage URLs are short lived. Keep `AUTH_PASSWORD` and service account configuration secret, use HTTPS in production, and persist `/data` if sessions should survive restarts.
