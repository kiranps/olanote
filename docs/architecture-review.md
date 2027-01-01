# OlaNote Architectural Review

**Date:** 2026-12-25  
**Repository:** `kiranps/olanote`  
**Scope:** Reevaluation of the post-refactor architecture across `apps/frontend`, `apps/backend`, GCS-backed SQLite Sync (`cloudsync`), MCP server integration, security posture, and operational readiness.

---

## 1. Executive Summary

OlaNote is a **local-first, browser-hosted note-taking workspace** backed by **SQLocal + `@sqliteai/sqlite-wasm` (with `sqlite-sync` 1.2.4)** on OPFS, paired with a **Rust (`axum`) sync & MCP service** (`apps/backend`) that persists the canonical `olanote.sqlite3` database object in **Google Cloud Storage (GCS)**.

Following the recent architectural refactor:
- **Sync moved from custom `sqlite3session` changesets + browser-direct GCS presigned URLs** to the **SQLite Sync (`cloudsync` CRDT) extension** (`1.2.4`) running identically in both the browser (WASM) and the Rust backend (native `cloudsync.so`).
- **Frontend moved from a custom Bun server** to a **static Vite + React 19 SPA** deployed to **Firebase Hosting** (with COOP/COEP/CORP headers for OPFS).
- **Backend moved from a thin credential broker** to a **stateful-per-request SQLite Sync & MCP server** (`olanote-sync`) designed for Cloud Run, exposing:
  - `POST /sync?username=...&since=...` for binary `cloudsync` payload exchange.
  - `/mcp` (Streamable HTTP via `rmcp`) exposing `list_pages`, `get_page`, `create_page`, `update_page`, and `delete_page` so AI clients can read/edit the same synced workspace.

The new design dramatically simplifies client-side conflict/rebase logic by delegating CRDT state tracking to `cloudsync` and unlocks native AI tool access via MCP. However, it currently operates in a **local-dev / single-user trust model** with **no server-side authentication on `/sync` or `/mcp`**, **client-bundled login credentials**, and **full-database download/upload on every backend write/sync**.

---

## 2. System Architecture Overview

```mermaid
flowchart LR
    subgraph Browser["Browser (Firebase Hosting / Vite, COOP/COEP)"]
        UI["React 19 + BlockNote + Mantine UI"]
        Repo["PageRepository + Drizzle ORM"]
        SQLocal["SQLocalDrizzle + sqlite_sync_worker"]
        SyncClient["syncRemote() + Web Locks API"]
        UI --> Repo --> SQLocal
        Repo --> SyncClient
    end

    subgraph AI["AI Clients (e.g. Claude Code)"]
        MCPClient["MCP HTTP Client"]
    end

    subgraph Backend["Rust Service (apps/backend / Cloud Run)"]
        SyncAPI["POST /sync (cloudsync_payload_apply/encode)"]
        MCPAPI["/mcp (rmcp Streamable HTTP)"]
        DBOps["tempfile + rusqlite + cloudsync.so"]
        SyncAPI --> DBOps
        MCPAPI --> DBOps
    end

    subgraph Cloud["Object Storage"]
        GCS["GCS Bucket / fake-gcs-server\n(user/<user>/apps/olanote/olanote.sqlite3)"]
    end

    SyncClient -- "POST /sync?username=&since=" --> SyncAPI
    MCPClient -- "HTTP /mcp" --> MCPAPI
    DBOps -- "Download & Conditional Upload (if_generation_match)" --> GCS
```

### Component Inventory

| Component | Path | Stack | Responsibility |
| :--- | :--- | :--- | :--- |
| **Frontend SPA** | `apps/frontend/` | Vite 8, React 19, TypeScript, Tailwind CSS v4, Mantine 8, BlockNote 0.58, TanStack Query, Firebase Hosting | Local-first UI, Drizzle ORM + SQLocal OPFS persistence, client-side `cloudsync` payload exchange. |
| **Frontend Sync** | `apps/frontend/src/lib/sqlite_sync/` | `@sqliteai/sqlite-wasm` (`1.2.4`), `sqlocal`, Web Locks API | Runs `cloudsync` in a Web Worker, tracks `custom_sync_checkpoints`, exchanges binary payloads with `/sync`. |
| **Backend Service** | `apps/backend/` | Rust (2024 edition), Axum 0.8, `rusqlite` (`load_extension`), `google-cloud-storage`, `rmcp` v3 | Executes `cloudsync` merges on `/sync`, serves MCP CRUD tools on `/mcp`, persists `olanote.sqlite3` in GCS. |
| **Local Emulator** | `docker-compose.yml` | `fsouza/fake-gcs-server:1.56.1` + `curl` init | Local GCS emulation and bucket initialization (`selfhostzero`). |

---

## 3. Data & Sync Architecture

### 3.1 Browser Persistence & Migrations
- **OPFS via SQLocal:** `apps/frontend/src/data/db/index.ts` opens `/olanote.sqlite3` using `createSQLiteSyncClient()` backed by a dedicated module worker (`sqlite_sync_worker.ts`) running `@sqliteai/sqlite-wasm`.
- **Cross-Origin Isolation:** Both `vite.config.ts` and `firebase.json` configure `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`, and `Cross-Origin-Resource-Policy: same-origin`.
- **Drizzle Migrations & `cloudsync` Init:** Pending SQL migrations (`0000_pages.sql`, `0001_pages_sync_defaults.sql`) are applied at startup via `migrate()`, followed by `cloudsync_init('pages', 'cls', 0)`.

### 3.2 `cloudsync` CRDT Synchronization (`/sync`)
- **Client Exchange (`apps/frontend/src/lib/sqlite_sync/sync.ts`):**
  1. Acquires a browser-wide Web Lock (`navigator.locks.request("sqlite-sync:remote-sync", ...)`), safely serializing syncs across multiple open tabs.
  2. Queries `cloudsync_changes` for local changes (`site_id = cloudsync_siteid()`) since `push_version` using `cloudsync_payload_encode(...)`.
  3. Sends `POST /sync?username=<user>&since=<pull_version>` with the binary payload.
  4. Receives `X-Sync-Version` and the remote binary delta, applies it inside a transaction (`PRAGMA defer_foreign_keys = ON; SELECT cloudsync_payload_apply(...)`), and updates `custom_sync_checkpoints`.
- **Backend Exchange (`apps/backend/src/main.rs` & `database.rs`):**
  1. Acquires an in-process `tokio::sync::Mutex` (`state.lock`).
  2. Downloads `gs://<bucket>/user/<username>/apps/olanote/olanote.sqlite3` (recording its GCS `generation`).
  3. In `spawn_blocking`, writes the DB to a `tempfile::tempdir()`, loads `cloudsync.so`, runs `ensure_pages_schema()` + `cloudsync_payload_apply` + `cloudsync_payload_encode` (`since..version`), and calls `cloudsync_terminate()` before closing.
  4. Uploads the modified `.sqlite3` file back to GCS with `set_if_generation_match(generation)`.

### 3.3 MCP Server (`/mcp`)
- `apps/backend/src/mcp.rs` exposes 5 tools (`list_pages`, `get_page`, `create_page`, `update_page`, `delete_page`) over Streamable HTTP (`rmcp`).
- Read tools (`list_pages`, `get_page`) download the GCS SQLite snapshot and query it read-only.
- Write tools (`create_page`, `update_page`, `delete_page`) acquire `state.lock`, download the DB, open it with `cloudsync.so`, execute validated mutations (including `validate_document`, cycle-checking `validate_parent`, and recursive subtree `delete_page_tx`), commit, and upload back to GCS with `if_generation_match`. Because `cloudsync` tracks all writes, edits made by AI agents automatically sync to the browser on its next `/sync`.

---

## 4. Authentication & Security Posture

### Current Gaps (Critical for Production)
1. **Unauthenticated `/sync` and `/mcp` Endpoints (`apps/backend/src/main.rs`):**
   - `POST /sync` only checks `query.username == state.user` (`OLANOTE_USER`, default `kiran`). Anyone who can reach the backend URL can read/write the workspace via `/sync` or `/mcp`.
   - As `README.md` explicitly notes, production deployment requires adding server-side authentication before exposing `/sync` or `/mcp` publicly.
2. **Client-Side Login Credentials Bundled in Browser JS (`apps/frontend/src/features/auth/session.ts`):**
   - `VITE_LOCAL_USERNAME` and `VITE_LOCAL_PASSWORD` are compiled directly into the frontend bundle and checked locally in the browser (`localStorage.setItem("olanote.loggedIn", "1")`). This provides zero real security against anyone inspecting the deployed bundle.
3. **Overly Permissive CORS (`apps/backend/src/main.rs:29-38`):**
   - `CorsLayer::new().allow_origin(Any)` permits any website to issue cross-origin `POST /sync` or `/mcp` requests. While `rmcp` checks `Host` via `OLANOTE_ALLOWED_HOSTS` (defaulting to loopback), `/sync` has no origin restriction.

### Positive Security Controls
- **Non-Root Container & `cargo-chef` Build (`apps/backend/Dockerfile`):** Runs as `USER 65532:65532` on `debian:bookworm-slim` with a 32 MiB body limit (`DefaultBodyLimit::max(32 * 1024 * 1024)`).
- **Restricted SQLite Extension Loading (`database.rs:491-494`):** Uses `rusqlite::LoadExtensionGuard` so extension loading is only enabled for the configured `SQLITE_SYNC_EXTENSION` path and immediately disabled afterward.
- **Host Header Validation on `/mcp`:** `OLANOTE_ALLOWED_HOSTS` protects `/mcp` against DNS rebinding attacks when configured properly.

---

## 5. Performance, Scalability & Operational Risks

| Area | Current Behavior | Risk / Limitation |
| :--- | :--- | :--- |
| **Full-DB Download/Upload per Request** | Every `/sync` and every MCP read/write downloads the entire `olanote.sqlite3` from GCS to `/tmp`; every write/sync re-uploads the entire file. | Latency and GCS egress/ingress scale linearly with total database size (and `cloudsync_changes` history), and `/tmp` disk/memory usage grows with DB size. |
| **Single-Instance Process Lock (`state.lock`)** | Backend serializes mutations using an in-memory `tokio::sync::Mutex`. | Horizontal scaling across multiple Cloud Run instances will cause GCS `412 Precondition Failed` conflicts under concurrent `/sync` or `/mcp` writes (no retry loop on `upload_database` 412s). |
| **No `cloudsync` History Compaction** | `cloudsync_changes` grows monotonically as edits accumulate. | Over time, `olanote.sqlite3` size and `cloudsync_payload_encode` scan times increase unless history is periodically pruned/compacted. |
| **Sync Triggering** | Frontend syncs on login, remembered session open, navbar Sync button, and before logout. | No automatic background sync on `online`, `visibilitychange`, or post-edit debounce; offline/background changes wait for manual sync or reload. |
| **Documentation Drift (`AGENTS.md`)** | `AGENTS.md` still describes the original `bun-react-tailwind-template` (`/api/hello`, `APITester.tsx`, "no test suite"). | Misleads contributors and coding agents about build, test, and project layout. |

---

## 6. Prioritized Recommendations

### Immediate / Pre-Production Blockers
1. **Add Server-Side Authentication:** Protect `/sync` and `/mcp` with real token/session verification (e.g., Google Identity / Firebase Auth JWT verification or OAuth bearer tokens) and remove `VITE_LOCAL_USERNAME` / `VITE_LOCAL_PASSWORD` from the frontend bundle.
2. **Restrict CORS Origins:** Replace `allow_origin(Any)` in `apps/backend/src/main.rs` with an explicit `FRONTEND_ORIGIN` allowlist.
3. **Update `AGENTS.md`:** Replace the stale template instructions with the actual Vite + `sqlocal` + Rust `apps/backend` + `bun test` / `cargo test` workflows.

### Medium-Term Reliability & Performance
4. **Handle GCS `412` Retries in Backend:** Add optimistic-concurrency retry logic in `exchange()` and `mutate_database()` if `upload_database()` fails with `412 Precondition Failed` (enabling safe multi-instance Cloud Run scaling).
5. **Local Disk Caching / Warm DB in Backend:** For single-instance deployments (or sticky sessions), cache the downloaded `olanote.sqlite3` + `generation` in memory/disk and only re-download if GCS metadata/generation changed, avoiding redundant full-file downloads on every `list_pages`/`get_page` or `/sync`.
6. **Automatic Frontend Sync Triggers:** Trigger `sync()` on `online` events and `visibilitychange` (or a debounced post-edit timer) so edits propagate without manual clicks.

### Long-Term
7. **Database / History Maintenance:** Periodically compact or archive old `cloudsync_changes` tombstones/history, or transition to a persistent/replicated storage tier (e.g., Turso/LibSQL, Litestream, or Cloud SQL) if workspace sizes grow beyond tens of megabytes.
