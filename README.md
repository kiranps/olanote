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
VITE_SYNC_SERVICE_BASE_URL=http://127.0.0.1:3001 bun run --no-env-file build --mode prod
bun run --no-env-file preview --mode prod
```

Stop the development server before starting preview. Both use port 3000.
For deployment, run `just build_frontend` from the repository root and serve
the generated `apps/frontend/dist/` directory through a production web server.

Configure the frontend in `apps/frontend/.env.local` for development and
`apps/frontend/.env.prod` for production builds. `VITE_SYNC_SERVICE_BASE_URL` sets the
backend origin. Leave it empty to use the frontend's origin. The sync endpoint
uses `/sync`, and the Vite server and preview use port 3000.
The `VITE_LOCAL_USERNAME` and `VITE_LOCAL_PASSWORD` settings are the existing
client-side login credentials and are included in the browser bundle.
`just build_frontend` selects the production configuration.

To type check:

```bash
bun run typecheck
```

Run `bun run lint` to lint the code, `bun run format` to apply formatting, and `bun run format:check` to check formatting.

## Workspace storage

OlaNote saves pages and BlockNote content locally in the browser using SQLocal
and Drizzle ORM. Open the app on localhost or an HTTPS origin with OPFS support.

See the [data layer README](apps/frontend/src/data/README.md) for the schema,
database initialization, and migrations.

## Tests

Run `bun test` from `apps/frontend`.

Use Bun 1.4.5 for dependency management and tests, and Node.js 24 LTS for Vite.

## Remote synchronization

The frontend syncs on login, on opening a remembered session, from the navbar
sync button, and before logout. A failed sync keeps the workspace open so the
user can retry. The Rust service exposes `POST /sync?username=kiran&since=0`
and exchanges binary SQLite Sync payloads with the browser.

Install the native [SQLite Sync extension](https://github.com/sqliteai/sqlite-sync/releases)
version 1.2.4 and configure the backend from the repository root:

```bash
apps/backend/scripts/download-extension.sh
cp apps/backend/.env.example apps/backend/.env
```

The download script targets Linux x86-64. The extension needs OpenSSL 3
shared libraries available to the host loader. On NixOS, set `LD_LIBRARY_PATH`
in `apps/backend/.env` to the OpenSSL library directory.

Start the fake GCS server with `scripts/start-gcs.sh`. This creates the configured
bucket if needed. Then run `just start_backend` and `just start_frontend_dev` in
separate terminals.
Just loads `apps/backend/.env` before starting the Rust process on the host at
`127.0.0.1:3001`. The local frontend connects directly to that backend.
Configure the native library path, GCS bucket, emulator endpoint, and optional
GCS access token in that file.
Both development and production use the `selfhostzero` bucket and the official
Google Cloud Storage Rust client. The local configuration sets
`STORAGE_EMULATOR_HOST` to use the emulator with anonymous credentials. In
production, the SDK uses Application Default Credentials to obtain and refresh
OAuth access tokens for the Cloud Run runtime service account.
The object path is `gs://<bucket>/user/<username>/apps/olanote/olanote.sqlite3`.
The backend uses `OLANOTE_USER` (default `kiran`) as the configured local
development account and relies on the app's current local-only login.
Production deployment requires server-side user authentication and routing
`/sync` to the Rust service.

## MCP server

The Rust service exposes an MCP server over Streamable HTTP at
`http://127.0.0.1:3001/mcp` so AI clients can read and edit pages for the
configured `OLANOTE_USER`. It provides these tools:

- `list_pages`: list page metadata (`id`, `parentId`, `title`, `sortOrder`,
  `hasChildren`) without document content.
- `get_page`: get one page including its BlockNote document JSON.
- `create_page`: create a page with optional `id`, `parentId`, `title`,
  `document`, and `sortOrder`.
- `update_page`: partially update a page's `parentId`, `title`, `document`, or
  `sortOrder`.
- `delete_page`: delete a leaf page, or the full subtree with `cascade=true`.

MCP writes are recorded through SQLite Sync and propagate on the next frontend
sync. Connect a client such as Claude Code with:

```bash
claude mcp add --transport http olanote http://127.0.0.1:3001/mcp
```

Set `OLANOTE_PORT` to change the backend port. The service defaults to
`127.0.0.1` and accepts `OLANOTE_HOST` to change its bind address. It accepts
`OLANOTE_ALLOWED_HOSTS` as a comma-separated list of hostnames or `host:port`
authorities allowed in the `Host` header, defaulting to loopback hosts. Public
deployments must set it to the client-facing hostname, such as
`OLANOTE_ALLOWED_HOSTS=olanote-sdbxmgstba-el.a.run.app`. The service does not
authenticate MCP requests. Add authentication before exposing it remotely.

## Backend container

From `apps/backend`, run:

```bash
just build
just push
just deploy
```

The build targets Linux amd64 and downloads SQLite Sync 1.2.4. The image
includes the extension and its OpenSSL dependencies and listens on port 3001.
Images are tagged with the short Git commit ID. Set `OLANOTE_REGISTRY`,
`OLANOTE_REGION`, or `OLANOTE_SERVICE` to override the Artifact Registry image
path, Cloud Run region, or service name. The deployment updates the existing
Cloud Run service in the `selfhostzero` project with the pushed image and
configures the `selfhostzero` bucket. Its runtime service account needs
`roles/storage.objectUser` on that bucket.
