import type { SyncBatch, SyncCandidate, SyncConflict } from "./types";
import type { Database, Sqlite3Static } from "@sqlite.org/sqlite-wasm";
import {
  SqliteChanges,
  SyncConflictError,
  type ChangeSession,
} from "./changeset";

export type SyncStoreOptions = {
  schemaVersion: number;
  seed?: (db: Database) => void;
  validate?: (db: Database) => void;
};

export type SyncSnapshotHandle = {
  db: Database;
  version: number;
  close(): void;
};

type Entry = { id: number; bytes: Uint8Array<ArrayBuffer> };

const internalTables = new Set([
  "sync_state",
  "sync_outbox",
  "sync_candidate",
  "sync_conflicts",
]);

export class SyncStore {
  readonly #changes: SqliteChanges;
  readonly #schemaVersion: number;
  readonly #seed?: (db: Database) => void;
  readonly #validate?: (db: Database) => void;

  constructor(
    readonly sqlite: Sqlite3Static,
    readonly db: Database,
    options: SyncStoreOptions,
  ) {
    this.#changes = new SqliteChanges(sqlite);
    this.#schemaVersion = options.schemaVersion;
    this.#seed = options.seed;
    this.#validate = options.validate;
    this.#ensureSchema();
  }

  get schemaVersion() {
    return this.#schemaVersion;
  }

  #ensureSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sync_state (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        binding TEXT,
        version INTEGER NOT NULL
      ) STRICT;
      INSERT OR IGNORE INTO sync_state VALUES (1, NULL, 0);
      CREATE TABLE IF NOT EXISTS sync_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bytes BLOB NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sync_candidate (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        key TEXT NOT NULL,
        through_id INTEGER NOT NULL,
        generation TEXT NOT NULL,
        version INTEGER NOT NULL,
        bytes BLOB NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sync_conflicts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        detail TEXT NOT NULL
      ) STRICT;
    `);
  }

  capture(write: () => void, db = this.db) {
    return this.#changes.capture(db, write, this.#trackedTables(db));
  }

  beginCapture() {
    return this.#changes.startCapture(this.db, this.#trackedTables(this.db));
  }

  endCapture(session: ChangeSession) {
    return this.#changes.endCapture(session);
  }

  cancelCapture(session: ChangeSession) {
    this.#changes.cancelCapture(session);
  }

  #trackedTables(db: Database) {
    return db
      .selectObjects("SELECT name FROM sqlite_schema WHERE type = 'table'")
      .map((row) => row.name as string)
      .filter(
        (name) => !internalTables.has(name) && !name.startsWith("sqlite_"),
      );
  }

  enqueue(bytes: Uint8Array) {
    if (bytes.length) {
      this.db.exec({
        sql: "INSERT INTO sync_outbox(bytes) VALUES (?)",
        bind: [bytes],
      });
    }
  }

  addConflict(detail: string) {
    this.db.exec({
      sql: "INSERT INTO sync_conflicts(detail) VALUES (?)",
      bind: [detail],
    });
  }

  get version() {
    return Number(this.db.selectValue("SELECT version FROM sync_state"));
  }

  bind(binding: string) {
    const current = this.db.selectValue("SELECT binding FROM sync_state");
    if (current !== null && current !== binding) {
      throw new Error(
        "This local database is already linked to a different account or sync target.",
      );
    }
    if (current === null) {
      this.db.exec({
        sql: "UPDATE sync_state SET binding = ?",
        bind: [binding],
      });
    }
  }

  get conflicts(): SyncConflict[] {
    return this.db
      .selectObjects("SELECT id, detail FROM sync_conflicts ORDER BY id")
      .map((row) => ({
        id: row.id as number,
        detail: row.detail as string,
      }));
  }

  dismiss(id: number) {
    this.db.exec({
      sql: "DELETE FROM sync_conflicts WHERE id = ?",
      bind: [id],
    });
  }

  get candidate(): SyncCandidate | undefined {
    return this.db.selectObject(
      "SELECT key, through_id AS through, generation, version, bytes FROM sync_candidate",
    ) as SyncCandidate | undefined;
  }

  get pending() {
    return Boolean(this.db.selectValue("SELECT 1 FROM sync_outbox LIMIT 1"));
  }

  #outbox() {
    return this.db.selectObjects(
      "SELECT id, bytes FROM sync_outbox ORDER BY id",
    ) as Entry[];
  }

  #dropThrough(id: number) {
    this.db.exec({ sql: "DELETE FROM sync_outbox WHERE id <= ?", bind: [id] });
  }

  stage(generation: string, version: number): SyncCandidate | undefined {
    const existing = this.candidate;
    if (existing?.generation === generation) return existing;
    return this.db.transaction(() => {
      this.db.exec("DELETE FROM sync_candidate");
      const entries = this.#outbox();
      const last = entries.at(-1);
      if (!last) return;
      const bytes = this.#changes.group(entries.map((entry) => entry.bytes));
      if (!bytes.length) {
        this.#dropThrough(last.id);
        return;
      }
      const key = `changesets/${crypto.randomUUID()}.bin.gz`;
      this.db.exec({
        sql: "INSERT INTO sync_candidate VALUES (1, ?, ?, ?, ?, ?)",
        bind: [key, last.id, generation, version, bytes],
      });
      return { key, through: last.id, generation, version, bytes };
    });
  }

  acknowledge(candidate: SyncCandidate) {
    this.db.transaction(() => {
      if (
        this.candidate?.key !== candidate.key ||
        candidate.version !== this.version + 1
      ) {
        throw new Error("The published changeset is no longer staged.");
      }
      this.#dropThrough(candidate.through);
      this.db.exec("DELETE FROM sync_candidate");
      this.db.exec({
        sql: "UPDATE sync_state SET version = ?",
        bind: [candidate.version],
      });
    });
  }

  install(
    version: number,
    snapshot: SyncSnapshotHandle | undefined,
    batches: SyncBatch[],
  ) {
    const db = this.db;
    const current = this.version;
    if (version <= current) return;
    db.transaction(() => {
      db.exec("PRAGMA defer_foreign_keys = ON");
      const entries = this.#outbox();
      const candidate = this.candidate;
      for (const entry of entries.toReversed()) {
        this.#changes.apply(db, this.#changes.invert(entry.bytes));
      }
      if (snapshot) copySnapshot(snapshot.db, db);
      for (const batch of batches) this.#changes.apply(db, batch.bytes, true);
      this.#validate?.(db);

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
            this.#changes.capture(
              db,
              () => {
                this.#changes.apply(db, entry.bytes);
                this.#validate?.(db);
              },
              this.#trackedTables(db),
            ),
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
          if (!(error instanceof SyncConflictError)) throw error;
          this.addConflict(this.#changes.describe(entry.bytes));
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
        CREATE TABLE snapshot_info (version INTEGER NOT NULL, schema_version INTEGER NOT NULL) STRICT;
        INSERT INTO snapshot_info VALUES (0, ${this.#schemaVersion});
        CREATE TABLE receipts (key TEXT PRIMARY KEY, version INTEGER NOT NULL UNIQUE) STRICT;
      `);
      this.#seed?.(db);
      return this.sqlite.capi.sqlite3_js_db_export(db);
    } finally {
      db.close();
    }
  }

  openSnapshot(
    bytes: Uint8Array,
    version: number,
    writable = false,
  ): SyncSnapshotHandle {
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
          this.#schemaVersion ||
        db.selectValue("SELECT count(*) FROM receipts") !== version ||
        db.selectValue(
          "SELECT count(*) FROM receipts WHERE version < 1 OR version > ?",
          [version],
        ) !== 0
      ) {
        throw new Error("Invalid sync snapshot.");
      }
      this.#validate?.(db);
      return { db, version, close: () => db.close() };
    } catch (error) {
      db.close();
      throw error;
    }
  }

  receiptKey(snapshot: SyncSnapshotHandle, version: number) {
    return snapshot.db.selectValue(
      "SELECT key FROM receipts WHERE version = ?",
      [version],
    ) as string | undefined;
  }

  checkpoint(snapshot: SyncSnapshotHandle, batches: SyncBatch[]) {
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
      this.#validate?.(db);
      db.exec({
        sql: "UPDATE snapshot_info SET version = ?",
        bind: [batches.at(-1)?.version ?? snapshot.version],
      });
    });
    return this.sqlite.capi.sqlite3_js_db_export(db);
  }
}

function copySnapshot(from: Database, to: Database) {
  const tables = from
    .selectObjects(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT IN ('snapshot_info', 'receipts') AND name NOT LIKE 'sqlite_%'",
    )
    .map((row) => row.name as string);
  to.exec("PRAGMA defer_foreign_keys = ON");
  for (const table of tables)
    to.exec(`DELETE FROM "${table.replaceAll('"', '""')}"`);
  for (const table of tables) {
    const escaped = table.replaceAll('"', '""');
    const rows = from.selectArrays(`SELECT * FROM "${escaped}"`);
    for (const row of rows) {
      const placeholders = row.map(() => "?").join(", ");
      to.exec({
        sql: `INSERT INTO "${escaped}" VALUES (${placeholders})`,
        bind: row,
      });
    }
  }
}
