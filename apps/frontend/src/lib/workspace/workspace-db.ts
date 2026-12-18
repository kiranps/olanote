import type { Database, Sqlite3Static } from "@sqlite.org/sqlite-wasm";
import type { SyncBatch, SyncCandidate, SyncWorkspace } from "../sync";
import { SqliteChanges, WorkspaceConflict } from "./sqlite-changes";
import {
  initialPages,
  type WorkspaceChange,
  type WorkspaceData,
} from "./workspace-data";

export const schemaVersion = 1;
const pagesSchema = `
  CREATE TABLE pages (
    id TEXT PRIMARY KEY NOT NULL,
    parent_id TEXT REFERENCES pages(id),
    title TEXT NOT NULL,
    document TEXT NOT NULL CHECK (json_valid(document) AND json_type(document) = 'array'),
    sort_order INTEGER NOT NULL
  ) STRICT;
`;
const readPages =
  "SELECT id, parent_id, title, document, sort_order FROM pages ORDER BY sort_order, id";
const insertPage = "INSERT INTO pages VALUES (?, ?, ?, ?, ?)";

type Entry = { id: number; bytes: Uint8Array<ArrayBuffer> };
export type Snapshot = { db: Database; version: number; close(): void };

function seed(db: Database) {
  initialPages.forEach((page, index) => {
    db.exec({
      sql: insertPage,
      bind: [
        page.id,
        page.parentId,
        page.title,
        JSON.stringify(page.document),
        index + 1,
      ],
    });
  });
}

function copyPages(from: Database, to: Database) {
  const rows = from.selectArrays(readPages);
  to.exec("DELETE FROM pages");
  for (const row of rows) to.exec({ sql: insertPage, bind: row });
}

function checkTree(db: Database) {
  if (
    db.selectValue("PRAGMA foreign_key_check") !== undefined ||
    db.selectValue(`
      WITH RECURSIVE ancestors(id, parent) AS (
        SELECT id, parent_id FROM pages WHERE parent_id IS NOT NULL
        UNION
        SELECT ancestors.id, pages.parent_id
        FROM ancestors JOIN pages ON pages.id = ancestors.parent
        WHERE pages.parent_id IS NOT NULL
      )
      SELECT 1 FROM ancestors WHERE id = parent LIMIT 1
    `) !== undefined
  ) {
    throw new WorkspaceConflict("The change would leave an invalid page tree.");
  }
}

export class WorkspaceDb implements SyncWorkspace<Snapshot> {
  readonly #changes: SqliteChanges;
  readonly #db: Database;

  constructor(
    readonly sqlite: Sqlite3Static,
    db: Database,
  ) {
    this.#changes = new SqliteChanges(sqlite);
    this.#db = db;
    this.#migrate();
  }

  get schemaVersion() {
    return schemaVersion;
  }

  #migrate() {
    const db = this.#db;
    db.exec(
      "PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL; PRAGMA trusted_schema = OFF",
    );
    const version = db.selectValue("PRAGMA user_version");
    if (version === 3) return;
    if (version !== 0 && version !== 1 && version !== 2) {
      throw new Error(`Unsupported workspace schema version: ${version}`);
    }
    db.transaction(() => {
      db.exec("PRAGMA defer_foreign_keys = ON");
      if (version !== 0) db.exec("ALTER TABLE pages RENAME TO legacy_pages");
      db.exec(pagesSchema);
      if (version === 0) seed(db);
      else {
        const order = version === 1 ? "position" : "sort_order, position";
        db.exec(`
          INSERT INTO pages
            SELECT id, parent_id, title, document, row_number() OVER (ORDER BY ${order})
            FROM legacy_pages;
          DROP TABLE legacy_pages;
        `);
      }
      db.exec(`
        CREATE TABLE sync_state (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          binding TEXT,
          version INTEGER NOT NULL
        ) STRICT;
        INSERT INTO sync_state VALUES (1, NULL, 0);
        CREATE TABLE sync_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, bytes BLOB NOT NULL) STRICT;
        CREATE TABLE sync_candidate (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          key TEXT NOT NULL,
          through_id INTEGER NOT NULL,
          generation TEXT NOT NULL,
          version INTEGER NOT NULL,
          bytes BLOB NOT NULL
        ) STRICT;
        CREATE TABLE sync_conflicts (id INTEGER PRIMARY KEY AUTOINCREMENT, detail TEXT NOT NULL) STRICT;
        PRAGMA user_version = 3;
      `);
      if (version !== 0) {
        const baseline = new this.sqlite.oo1.DB(":memory:");
        try {
          baseline.exec(pagesSchema);
          seed(baseline);
          this.#enqueue(
            this.#changes.capture(baseline, () => copyPages(db, baseline)),
          );
        } finally {
          baseline.close();
        }
      }
    });
  }

  read(): WorkspaceData {
    const workspace: WorkspaceData = { pages: [], documents: {} };
    for (const row of this.#db.selectObjects(readPages)) {
      const id = row.id as string;
      workspace.pages.push({
        id,
        parentId: row.parent_id as string | null,
        title: row.title as string,
      });
      const document = JSON.parse(
        row.document as string,
      ) as WorkspaceData["documents"][string];
      if (document.length > 0)
        Object.defineProperty(workspace.documents, id, {
          value: document,
          enumerable: true,
          configurable: true,
          writable: true,
        });
    }
    return workspace;
  }

  get version() {
    return Number(this.#db.selectValue("SELECT version FROM sync_state"));
  }

  bind(binding: string) {
    const current = this.#db.selectValue("SELECT binding FROM sync_state");
    if (current !== null && current !== binding) {
      throw new Error(
        "This browser workspace is already linked to a different account or workspace.",
      );
    }
    if (current === null) {
      this.#db.exec({
        sql: "UPDATE sync_state SET binding = ?",
        bind: [binding],
      });
    }
  }

  get conflicts() {
    return this.#db
      .selectObjects("SELECT id, detail FROM sync_conflicts ORDER BY id")
      .map((row) => ({
        id: row.id as number,
        detail: row.detail as string,
      }));
  }

  dismiss(id: number) {
    this.#db.exec({
      sql: "DELETE FROM sync_conflicts WHERE id = ?",
      bind: [id],
    });
  }

  #enqueue(bytes: Uint8Array) {
    if (bytes.length) {
      this.#db.exec({
        sql: "INSERT INTO sync_outbox(bytes) VALUES (?)",
        bind: [bytes],
      });
    }
  }

  #updateField(
    id: string,
    field: "title" | "document",
    value: string,
    expected?: string,
  ) {
    const db = this.#db;
    const current = db.selectValue(`SELECT ${field} FROM pages WHERE id = ?`, [
      id,
    ]);
    if (current === value) return;
    if (
      current === undefined ||
      (expected !== undefined && current !== expected)
    ) {
      db.exec({
        sql: "INSERT INTO sync_conflicts(detail) VALUES (?)",
        bind: [
          JSON.stringify(
            { pageId: id, field, published: current, attempted: value },
            null,
            2,
          ),
        ],
      });
      return;
    }
    db.exec({
      sql: `UPDATE pages SET ${field} = ? WHERE id = ?`,
      bind: [value, id],
    });
  }

  #pageExists(id: string | null) {
    return (
      id === null ||
      this.#db.selectValue("SELECT 1 FROM pages WHERE id = ?", [id]) === 1
    );
  }

  save(change: WorkspaceChange) {
    const db = this.#db;
    db.transaction(() => {
      try {
        const bytes = db.savepoint(() =>
          this.#changes.capture(db, () => {
            switch (change.type) {
              case "create":
                if (!this.#pageExists(change.page.parentId)) {
                  throw new WorkspaceConflict("The parent page was removed.");
                }
                db.exec({
                  sql: `INSERT INTO pages (id, parent_id, title, document, sort_order)
                VALUES (?, ?, ?, '[]', (SELECT coalesce(max(sort_order), 0) + 1 FROM pages))
                ON CONFLICT(id) DO NOTHING`,
                  bind: [
                    change.page.id,
                    change.page.parentId,
                    change.page.title,
                  ],
                });
                break;
              case "delete":
                db.exec({
                  sql: `WITH RECURSIVE subtree(id) AS (
                SELECT id FROM pages WHERE id = ?
                UNION ALL
                SELECT pages.id FROM pages JOIN subtree ON pages.parent_id = subtree.id
              ) DELETE FROM pages WHERE id IN (SELECT id FROM subtree)`,
                  bind: [change.id],
                });
                break;
              case "move":
                if (
                  !this.#pageExists(change.id) ||
                  !this.#pageExists(change.parentId)
                ) {
                  throw new WorkspaceConflict(
                    "A page in the move was removed.",
                  );
                }
                db.exec({
                  sql: "UPDATE pages SET parent_id = ? WHERE id = ?",
                  bind: [change.parentId, change.id],
                });
                for (const [index, id] of change.siblingIds.entries()) {
                  db.exec({
                    sql: "UPDATE pages SET sort_order = ? WHERE id = ? AND parent_id IS ?",
                    bind: [index + 1, id, change.parentId],
                  });
                }
                checkTree(db);
                break;
              case "rename":
                this.#updateField(
                  change.id,
                  "title",
                  change.title,
                  change.previous,
                );
                break;
              case "edit":
                this.#updateField(
                  change.id,
                  "document",
                  JSON.stringify(change.document),
                  JSON.stringify(change.previous ?? []),
                );
                break;
            }
          }),
        );
        this.#enqueue(bytes);
      } catch (error) {
        if (!(error instanceof WorkspaceConflict)) throw error;
        db.exec({
          sql: "INSERT INTO sync_conflicts(detail) VALUES (?)",
          bind: [
            JSON.stringify(
              { reason: error.message, attempted: change },
              null,
              2,
            ),
          ],
        });
      }
    });
  }

  get candidate(): SyncCandidate | undefined {
    return this.#db.selectObject(
      "SELECT key, through_id AS through, generation, version, bytes FROM sync_candidate",
    ) as SyncCandidate | undefined;
  }

  get pending() {
    return Boolean(this.#db.selectValue("SELECT 1 FROM sync_outbox LIMIT 1"));
  }

  #outbox() {
    return this.#db.selectObjects(
      "SELECT id, bytes FROM sync_outbox ORDER BY id",
    ) as Entry[];
  }

  #dropThrough(id: number) {
    this.#db.exec({ sql: "DELETE FROM sync_outbox WHERE id <= ?", bind: [id] });
  }

  stage(generation: string, version: number) {
    const existing = this.candidate;
    if (existing?.generation === generation) return existing;
    return this.#db.transaction(() => {
      this.#db.exec("DELETE FROM sync_candidate");
      const entries = this.#outbox();
      const last = entries.at(-1);
      if (!last) return;
      const bytes = this.#changes.group(entries.map((entry) => entry.bytes));
      if (!bytes.length) {
        this.#dropThrough(last.id);
        return;
      }
      const key = `changesets/${crypto.randomUUID()}.bin.gz`;
      this.#db.exec({
        sql: "INSERT INTO sync_candidate VALUES (1, ?, ?, ?, ?, ?)",
        bind: [key, last.id, generation, version, bytes],
      });
      return { key, through: last.id, generation, version, bytes };
    });
  }

  install(
    version: number,
    snapshot: Snapshot | undefined,
    batches: SyncBatch[],
  ) {
    const db = this.#db;
    const current = this.version;
    if (version <= current) return;
    db.transaction(() => {
      db.exec("PRAGMA defer_foreign_keys = ON");
      const entries = this.#outbox();
      const candidate = this.candidate;
      for (const entry of entries.toReversed()) {
        this.#changes.apply(db, this.#changes.invert(entry.bytes));
      }
      if (snapshot) copyPages(snapshot.db, db);
      for (const batch of batches) this.#changes.apply(db, batch.bytes, true);
      checkTree(db);

      const acknowledged =
        candidate &&
        (batches.some(
          (batch) =>
            batch.version === candidate.version && batch.key === candidate.key,
        ) ||
          snapshot?.db.selectValue(
            "SELECT 1 FROM receipts WHERE key = ? AND version = ?",
            [candidate.key, candidate.version],
          ));
      if (acknowledged) this.#dropThrough(candidate.through);
      db.exec("DELETE FROM sync_candidate");
      for (const entry of entries) {
        if (acknowledged && entry.id <= candidate.through) continue;
        try {
          const rebased = db.savepoint(() =>
            this.#changes.capture(db, () => {
              this.#changes.apply(db, entry.bytes);
              checkTree(db);
            }),
          );
          if (rebased.length)
            db.exec({
              sql: "UPDATE sync_outbox SET bytes = ? WHERE id = ?",
              bind: [rebased, entry.id],
            });
          else
            db.exec({
              sql: "DELETE FROM sync_outbox WHERE id = ?",
              bind: [entry.id],
            });
        } catch (error) {
          if (!(error instanceof WorkspaceConflict)) throw error;
          db.exec({
            sql: "INSERT INTO sync_conflicts(detail) VALUES (?)",
            bind: [this.#changes.describe(entry.bytes)],
          });
          db.exec({
            sql: "DELETE FROM sync_outbox WHERE id = ?",
            bind: [entry.id],
          });
        }
      }
      db.exec({ sql: "UPDATE sync_state SET version = ?", bind: [version] });
    });
  }

  initialSnapshot() {
    const db = new this.sqlite.oo1.DB(":memory:");
    try {
      db.exec(`
        ${pagesSchema}
        CREATE TABLE snapshot_info (version INTEGER NOT NULL, schema_version INTEGER NOT NULL) STRICT;
        INSERT INTO snapshot_info VALUES (0, ${schemaVersion});
        CREATE TABLE receipts (key TEXT PRIMARY KEY, version INTEGER NOT NULL UNIQUE) STRICT;
      `);
      seed(db);
      return this.sqlite.capi.sqlite3_js_db_export(db);
    } finally {
      db.close();
    }
  }

  openSnapshot(bytes: Uint8Array, version: number, writable = false): Snapshot {
    const { capi, wasm, oo1 } = this.sqlite;
    const db = new oo1.DB(":memory:");
    try {
      const ptr = wasm.allocFromTypedArray(bytes);
      const flags =
        capi.SQLITE_DESERIALIZE_FREEONCLOSE |
        (writable
          ? capi.SQLITE_DESERIALIZE_RESIZEABLE
          : capi.SQLITE_DESERIALIZE_READONLY);
      const result = capi.sqlite3_deserialize(
        db,
        "main",
        ptr,
        bytes.length,
        bytes.length,
        flags,
      );
      if (result !== capi.SQLITE_OK)
        throw new Error("Invalid SQLite snapshot.");
      db.exec("PRAGMA trusted_schema = OFF; PRAGMA foreign_keys = ON");
      if (
        db.selectValue("PRAGMA quick_check") !== "ok" ||
        db.selectValue("SELECT version FROM snapshot_info") !== version ||
        db.selectValue("SELECT schema_version FROM snapshot_info") !==
          schemaVersion ||
        db.selectValue("SELECT count(*) FROM receipts") !== version ||
        db.selectValue(
          "SELECT count(*) FROM receipts WHERE version < 1 OR version > ?",
          [version],
        ) !== 0
      ) {
        throw new Error("Invalid workspace snapshot.");
      }
      checkTree(db);
      return { db, version, close: () => db.close() };
    } catch (error) {
      db.close();
      throw error;
    }
  }

  receiptKey(snapshot: Snapshot, version: number) {
    return snapshot.db.selectValue(
      "SELECT key FROM receipts WHERE version = ?",
      [version],
    ) as string | undefined;
  }

  checkpoint(snapshot: Snapshot, batches: SyncBatch[]) {
    const { db } = snapshot;
    db.transaction(() => {
      db.exec("PRAGMA defer_foreign_keys = ON");
      for (const batch of batches) {
        this.#changes.apply(db, batch.bytes, true);
        db.exec({
          sql: "INSERT INTO receipts VALUES (?, ?)",
          bind: [batch.key, batch.version],
        });
      }
      checkTree(db);
      db.exec({
        sql: "UPDATE snapshot_info SET version = ?",
        bind: [batches.at(-1)?.version ?? snapshot.version],
      });
    });
    return this.sqlite.capi.sqlite3_js_db_export(db);
  }
}
