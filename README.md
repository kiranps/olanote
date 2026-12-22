# OlaNote

Run the following commands from `apps/frontend`.

To install dependencies:

```bash
bun install
```

To start a development server:

```bash
bun dev
```

To build and preview the production bundle locally:

```bash
bun run build
bun run preview
```

Stop the development server before starting preview. Both use port 3000. Deploy the generated `apps/frontend/dist/` directory through a production web server.

To type check:

```bash
bun run typecheck
```

Run `bun run lint` to lint the code, `bun run format` to apply formatting, and `bun run format:check` to check formatting.

## Workspace storage

OlaNote saves pages and BlockNote content to SQLite WASM in the browser's Origin Private File System (OPFS). Open the app in a browser with OPFS support on `localhost` or an HTTPS origin. The workspace belongs to that origin and browser profile. Clearing its site data removes the workspace.

Open one OlaNote tab per origin and profile. If a second tab cannot open the workspace, close the first tab and select **Try again**.

The frontend uses one SQLite database, `workspace.sqlite3`. The database
lifecycle and migrations are managed by `src/repository/db/`. Model definitions
are registered in `src/repository/models/index.ts` and share that connection.
The SQLite sync plugin in `src/lib/sqlite-sync/` captures writes to all model
tables in the same transaction as the local changes. HTTP transport lives in
`src/repository/exapi/`.

Use Bun 1.4.5 for dependency management and tests, and Node.js 24 LTS for Vite.

## Sync locally

The root `docker-compose.yml` contains the local development settings. Sign in
with username `kiran` and password `pass`. To change the local login,
set `AUTH_USERNAME` and `AUTH_PASSWORD` in the environment or compose file.
Keep `AUTH_USERNAME`, `APP_NAME` and `DATABASE_NAME` stable to retain access
to the same database. The local volume defaults to `./data` and can be
changed using `LOCAL_DATA_DIR`.

From the repository root, start the broker and the storage emulator with Podman
and the `podman-compose` provider:

```sh
podman-compose up --build -d
```

Run `bun dev` from `apps/frontend` and open `http://localhost:3000`. Sign in on
the OlaNote login page. The verified account is remembered in local storage
and the login page is skipped on subsequent visits. The workspace
syncs on entry and can continue offline if cloud sync fails. Use the topbar
sync control to retry, and the account menu to log out after a final sync
attempt. Use a second browser profile to
open the same account and workspace on another replica. To use a different
frontend origin, update `FRONTEND_ORIGIN` in `docker-compose.yml`.
The frontend reads service URLs from `apps/frontend/.env.local`. Copy
`apps/frontend/.env.local.example` to that path and set
`VITE_CREDENTIAL_BROKER_URL` and `VITE_GCS_EMULATOR_URL` for your local
services. Vite loads the file at startup, so restart it after changing URLs.
The broker permits credentialed CORS requests from its configured
`FRONTEND_ORIGIN`.

The browser saves each local edit to OPFS SQLite first. SQLite changesets
remain queued until GCS accepts the manifest update. If concurrent edits
conflict, the browser keeps the published value and offers the attempted
local edit for review in the sync menu. Snapshot compaction starts at
version 100 and runs at 100-version checkpoints while a client is syncing.

## Google Cloud Storage configuration

Run the broker on a Google Cloud runtime with a metadata-server service
account and a persistent local filesystem for `AUTH_DB_PATH`. Set
`FRONTEND_ORIGIN` to the public HTTPS origin and configure `GCS_BUCKET` and
`GCS_SIGNER_EMAIL`. Use the same `AUTH_USERNAME`, `APP_NAME` and
`DATABASE_NAME` across deployments that should access the same database. Leave the two
`GCS_EMULATOR_*` settings unset in production.

Presigned storage URLs expire after 30 minutes by default. Set
`GCS_SIGNED_URL_TTL_SECONDS` to change their lifetime (1–604800 seconds).

Enable the IAM Service Account Credentials API and grant the runtime account
`iam.serviceAccounts.signBlob` on the signing account. The signer needs object
read and create permissions for the workspace prefix and permission to replace
the manifest. Configure the private bucket CORS policy for the frontend
origin, with GET and PUT and the `Content-Type`, `Cache-Control`, and
`x-goog-if-generation-match` headers. Include `x-goog-generation` and
`x-goog-hash` in the bucket CORS `responseHeader` list so browsers can read
manifest metadata directly from the download and reuse the signed GET URL.
The browser calls the local emulator proxy at `http://localhost:4444`. Vite
forwards requests to the emulator at `http://localhost:4443` and exposes the
manifest generation and checksum headers to browser code.
The browser calls it directly, so CORS must allow the frontend origin and expose
`x-goog-generation` and `x-goog-hash`.
Serve the Vite production build and the credential broker on HTTPS origins
within the same site (for example, `notes.example.com` and `broker.example.com`),
so the strict SameSite refresh cookie can be sent on auth requests. Build with
`VITE_CREDENTIAL_BROKER_URL=https://broker.example.com` in
`apps/frontend/.env.local` and set the broker
`FRONTEND_ORIGIN=https://notes.example.com`. For example, Caddy can serve both:

```caddyfile
notes.example.com {
    header {
        Cross-Origin-Opener-Policy same-origin
        Cross-Origin-Embedder-Policy require-corp
        Cross-Origin-Resource-Policy same-origin
    }
    root * /srv/olanote/dist
    try_files {path} /index.html
    file_server
}

broker.example.com {
    reverse_proxy localhost:8080
}
```

Objects live under `gs://app-storage/users/{username}/{app_name}/{database_name}/`
with `APP_NAME=olanote` and `DATABASE_NAME=workspace` by default. The local
emulator stores these objects under `data/gcs/{bucket}/users/{username}/{app_name}/{database_name}/`.
The manifest tracks a snapshot and the ordered changesets after it. Snapshots
and changesets are immutable. Older objects are retained.

Run `bun test` from `apps/frontend` for SQLite migration and sync-state
tests, and `cargo test --locked --manifest-path apps/credential-broker/Cargo.toml`
from the root for broker tests.
