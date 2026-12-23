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

Start the fake GCS server with `just start_gcs`. This creates the default
`app-storage` bucket if needed.

Install the native [SQLite Sync extension](https://github.com/sqliteai/sqlite-sync/releases)
version 1.2.4 for your platform. For Linux x86-64, for example:

```bash
mkdir -p apps/backend/extensions
curl -fsSL https://registry.npmjs.org/@sqliteai/sqlite-sync-linux-x86_64/-/sqlite-sync-linux-x86_64-1.2.4.tgz \
  | tar -xz -C apps/backend/extensions --strip-components=1
```

Run `just start_backend` and `just start_frontend_dev` in separate terminals.
The Rust process runs on the host at `127.0.0.1:3001`. Vite proxies `/sync` to it.
The SQLite extension needs OpenSSL 3 shared libraries available to the host
loader. `just start_backend` locates OpenSSL 3 through the installed `openssl`
executable on Linux, including NixOS.

Optional environment variables are `SQLITE_SYNC_EXTENSION` (path to the native
library), `GCS_BUCKET` (default `app-storage`), `STORAGE_EMULATOR_HOST` (default
`http://127.0.0.1:4443`), and `GCS_ACCESS_TOKEN` (bearer token for a GCS endpoint).
The object path is `gs://<bucket>/user/<username>/apps/olanote/olanote.sqlite3`.
The backend uses the existing local development account, `kiran`, and relies
on the app's current local-only login. Production deployment requires server-side
user authentication and routing `/sync` to the Rust service.
