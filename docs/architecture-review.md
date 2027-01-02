# OlaNote Architectural Review

**Date:** 2027-01-02  
**Repository:** `kiranps/olanote` (`feat/litestream-gcs-sync`)  
**Scope:** Current architecture across `apps/frontend`, `apps/backend`, Litestream-style direct browser-to-GCS `cloudsync` replication, MCP server integration, security posture, and operational readiness.

---

## 1. Executive Summary

OlaNote is a **local-first, browser-hosted note-taking workspace** backed by **SQLocal + `@sqliteai/sqlite-wasm` (`cloudsync` 1.2.4)** on OPFS, paired with a **Litestream-inspired direct-to-GCS incremental sync** and a **thin Rust (`axum`) presigner & MCP service** (`apps/backend`).

Key architectural characteristics:
- **Direct Browser-to-GCS Incremental Sync:** The legacy `POST /sync` endpoint has been removed. The browser requests short-lived V4 signed URLs from `POST /storage/presign` and exchanges immutable, gzipped `cloudsync` delta segments (`deltas/*.bin.gz`), compacted snapshots (`snapshots/*.bin.gz` every **10** deltas), and `manifest.json` directly with GCS using optimistic concurrency (`x-goog-if-generation-match`).
- **Emulator-Agnostic App Code:** Local development uses a dev-only Vite proxy (`gcs-emulator-proxy` on `localhost:4444` in `apps/frontend/vite.config.ts`) to bridge `fake-gcs-server` (`localhost:4443`) with CORS and `x-goog-generation` headers. Neither `apps/frontend/src/` nor `apps/backend/src/presign.rs` contains emulator-specific branches.
- **CRDT Merge via `cloudsync`:** Both the browser (WASM) and the backend MCP server (native `cloudsync.so`) use `cloudsync_payload_encode` / `cloudsync_payload_apply` on `pages` so every replica keeps its own `site_id` and converges deterministically on concurrent edits.
- **Unauthenticated Dev/Personal Posture:** `POST /storage/presign` and `/mcp` are currently unauthenticated by design for personal/local workflows; server-side auth and tighter CORS are the primary pre-production steps.

---

## 2. System Architecture Overview

```mermaid
flowchart LR
    subgraph Browser["Browser (Firebase Hosting / Vite, COOP/COEP)"]
        UI["React 19 + BlockNote + Mantine UI"]
        Repo["PageRepository + Drizzle ORM"]
        SQLocal["SQLocalDrizzle + sqlite_sync_worker (OPFS)"]
        Sync["syncWithGcs() + Web Locks API"]
        UI --> Repo --> SQLocal
        Repo --> Sync
    end

    subgraph AI["AI Clients (e.g. Claude Code)"]
        MCPClient["MCP HTTP Client"]
    end

    subgraph Backend["Rust Service (apps/backend / Cloud Run)"]
        Presign["POST /storage/presign\n(SignedUrlBuilder)"]
        MCP["/mcp (rmcp Streamable HTTP)"]
        Litestream["litestream.rs + database.rs\n(:memory: + cloudsync.so + flate2)"]
        MCP --> Litestream
    end

    subgraph Cloud["Object Storage (GCS / Vite Dev Proxy localhost:4444)"]
        GCS["user/<user>/apps/olanote/litestream/\nmanifest.json + snapshots/ + deltas/"]
    end

    Sync -- "POST /storage/presign" --> Presign
    Sync -- "Direct GET/PUT (Signed URLs)" --> GCS
    MCPClient -- "HTTP /mcp" --> MCP
    Litestream -- "Read/Write + 412 Retry" --> GCS
```

### Component Inventory

| Component | Path | Stack | Responsibility |
| :--- | :--- | :--- | :--- |
| **Frontend SPA** | `apps/frontend/` | Vite 8, React 19, TypeScript, Tailwind CSS v4, Mantine 8, BlockNote 0.58, TanStack Query, Firebase Hosting | Local-first UI, Drizzle ORM + SQLocal OPFS persistence, direct GCS incremental sync. |
| **Frontend Sync** | `apps/frontend/src/lib/sqlite_sync/` | `@sqliteai/sqlite-wasm` (`1.2.4`), `sqlocal`, Web Locks API, `CompressionStream` | Tracks `custom_sync_checkpoints`, pulls/pushes incremental `cloudsync` deltas, compacts every 10 versions. |
| **Vite Dev Proxy** | `apps/frontend/vite.config.ts` | Node HTTP proxy plugin (`configureServer`) | Listens on `localhost:4444`, adds GCS CORS headers, bridges `fake-gcs-server` on `localhost:4443`. |
| **Presign Service** | `apps/backend/src/presign.rs` | Rust, Axum 0.8, `google-cloud-storage` (`SignedUrlBuilder`) | Issues V4 signed `GET`/`PUT` URLs (`PathStyle`, 15m TTL) with strict key & generation-match rules. |
| **Litestream & MCP** | `apps/backend/src/{litestream,database,mcp}.rs` | `rusqlite` (`cloudsync.so`), `flate2`, `rmcp` v3 | Exposes `list_pages`, `get_page`, `create_page`, `update_page`, `delete_page` over `/mcp`, backed by `litestream/`. |
| **Local Emulator** | `docker-compose.yml` | `fsouza/fake-gcs-server:1.56.1` | Local GCS object storage on port `4443` (`selfhostzero` bucket). |

---

## 3. Data & Sync Architecture

### 3.1 Browser Persistence & Migrations
- **OPFS via SQLocal:** `apps/frontend/src/data/db/index.ts` opens `/olanote.sqlite3` via `createSQLiteSyncClient()` in `sqlite_sync_worker.ts` using `@sqliteai/sqlite-wasm`.
- **Cross-Origin Isolation:** `vite.config.ts` and `firebase.json` set `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`, and `Cross-Origin-Resource-Policy: same-origin`.
- **Schema & `cloudsync` Init:** Drizzle migrations (`0000_pages.sql`, `0001_pages_sync_defaults.sql`) run at startup, followed by `cloudsync_init('pages', 'cls', 0)`.

### 3.2 Litestream-Style Incremental Sync (`gcs-sync.ts`)
Objects live under `gs://<bucket>/user/<username>/apps/olanote/litestream/`:
- `manifest.json` — `{ version, snapshot: { version, key }, deltas: [{ version, key }] }`
- `snapshots/<16-digit-version>.bin.gz` — gzipped full `cloudsync_changes` state (`L9`)
- `deltas/<16-digit-version>-<16-digit-version>.bin.gz` — immutable gzipped incremental `cloudsync` delta (`L0`)

**Sync Flow (`syncWithGcs`):**
1. **Cross-Tab Lock:** Acquires `navigator.locks.request("sqlite-sync:remote-sync", ...)`.
2. **Read Manifest:** Presigns `GET manifest.json` and reads `x-goog-generation`.
   - If `404` (first sync): uploads `snapshots/0000000000000000.bin.gz` (`x-goog-if-generation-match: 0`) and `manifest.json` (`version: 0`, `x-goog-if-generation-match: 0`).
3. **Incremental Pull:** Compares local `custom_sync_checkpoints.pull_version` (defaulting to `-1` for fresh replicas so version `0` is pulled) against `manifest.version`:
   - If behind `manifest.snapshot.version`: fetches the snapshot + all `deltas`.
   - Otherwise: fetches only `deltas` with `version > pull_version`.
   - Applies payloads transactionally via `cloudsync_payload_apply(...)`.
4. **Incremental Push:** Encodes local unsent rows (`db_version > push_version AND site_id = cloudsync_siteid()`). If non-empty, uploads `deltas/<v+1>-<v+1>.bin.gz` (`if-generation-match: 0`) and updates `manifest.json` with `x-goog-if-generation-match: <generation>`. On `412 Precondition Failed`, retries up to `6` times.
5. **Compaction (`SNAPSHOT_INTERVAL = 10`):** When `version - snapshot.version >= 10`, encodes full `cloudsync_changes` state, uploads `snapshots/<version>.bin.gz`, and updates `manifest.json` (`deltas: []`).

### 3.3 MCP Server (`/mcp`)
- `apps/backend/src/mcp.rs` exposes `list_pages`, `get_page`, `create_page`, `update_page`, and `delete_page` over Streamable HTTP (`rmcp`).
- `apps/backend/src/database.rs` reconstructs an `:memory:` SQLite DB with `cloudsync.so` from `manifest.json` + snapshot + deltas (`<= 10` segments).
- Mutations run inside a validated transaction (`validate_document`, `validate_parent` cycle check, recursive `delete_page_tx`), emit an incremental `deltas/*.bin.gz` segment, update `manifest.json` with `412` retries, and compact at `10` deltas.

---

## 4. Authentication & Security Posture

### Current State
1. **Unauthenticated Backend Endpoints (`main.rs`, `presign.rs`):**
   - `POST /storage/presign` and `/mcp` intentionally require no authentication in the current phase. Anyone with network access to the Cloud Run URL can request signed URLs for valid `litestream/` keys or call MCP tools.
2. **Client-Side Login (`apps/frontend/src/features/auth/session.ts`):**
   - `VITE_LOCAL_USERNAME` and `VITE_LOCAL_PASSWORD` are bundled into the frontend JS and checked locally in the browser (`localStorage`), serving as a local profile gate rather than security enforcement.
3. **Permissive Backend CORS (`main.rs`):**
   - `CorsLayer::new().allow_origin(Any)` allows any origin to call `/storage/presign` and `/mcp` (while `OLANOTE_ALLOWED_HOSTS` guards `/mcp` `Host` headers).

### Positive Security Controls
- **Strict Presign Key & Precondition Allowlist (`litestream.rs`, `presign.rs`):** Only `manifest.json`, `snapshots/<16d>.bin.gz`, and `deltas/<16d>-<16d>.bin.gz` are signable, with `deny_unknown_fields` and enforced `x-goog-if-generation-match: 0` on immutable objects.
- **Non-Root Container & Minimal Body Limit (`Dockerfile`, `main.rs`):** Runs as `USER 65532:65532` with `DefaultBodyLimit::max(4096)` (since bulk payloads go directly to GCS).
- **Restricted Extension Loading (`database.rs`):** `rusqlite::LoadExtensionGuard` loads only `SQLITE_SYNC_EXTENSION` and immediately disables extension loading.

---

## 5. Performance, Scalability & Operational Risks

| Area | Current Behavior | Risk / Limitation |
| :--- | :--- | :--- |
| **Bucket CORS Dependency** | Browser reads `x-goog-generation` from `GET`/`PUT` `manifest.json` responses. | Production `selfhostzero` bucket must configure CORS (`GET, PUT, OPTIONS`, allowing `Content-Type, x-goog-if-generation-match` and exposing `x-goog-generation, x-goog-hash`). |
| **GCS Object Retention** | Old `snapshots/*` and `deltas/*` objects are immutable and never deleted. | Long-lived workspaces accumulate superseded objects in GCS until a bucket lifecycle policy or cleanup job is added. |
| **MCP Cold Rehydration** | Each MCP call fetches `manifest + snapshot + <=9 deltas` into `:memory:`. | Bounded by `SNAPSHOT_INTERVAL = 10`, though frequent MCP reads could benefit from a generation-verified in-memory cache. |
| **No Background Sync Triggers** | Sync runs on login, remembered session open, navbar Sync button, and logout. | No automatic sync on `online` or `visibilitychange` events. |
| **Documentation Drift (`AGENTS.md`)** | `AGENTS.md` still references the original `bun-react-tailwind-template` boilerplate. | Needs updating to match Vite + `sqlocal` + `apps/backend`. |

---

## 6. Prioritized Recommendations

### Pre-Production Security
1. **Add Server-Side Auth:** Protect `/storage/presign` and `/mcp` with token/session verification (e.g., Firebase Auth / Google ID tokens) and remove `VITE_LOCAL_USERNAME` / `VITE_LOCAL_PASSWORD` from the frontend bundle.
2. **Restrict Backend CORS:** Replace `allow_origin(Any)` in `apps/backend/src/main.rs` with an explicit `FRONTEND_ORIGIN` allowlist, and apply the required CORS policy to the production GCS bucket.

### Operational & UX Improvements
3. **GCS Lifecycle Rule:** Add a GCS bucket lifecycle policy (or periodic cleanup) to expire superseded `deltas/` and old `snapshots/` behind the active `manifest.snapshot.version`.
4. **Automatic Frontend Sync Triggers:** Trigger `syncWithGcs()` on `window` `online` and `visibilitychange` events.
5. **Update `AGENTS.md`:** Align `AGENTS.md` with the current Vite + `sqlocal` + Rust `apps/backend` stack and test commands.
