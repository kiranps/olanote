import type { Database, Sqlite3Static } from "@sqlite.org/sqlite-wasm";
import { SyncConflictError, type ChangeSession } from "./changeset";
import { SyncStore, type SyncStoreOptions } from "./store";
import { SyncEngine } from "./sync-engine";
import type {
  SyncConflict,
  SyncAuthorization,
  SyncCredentials,
  SyncState,
  SyncTransport,
} from "./types";

export type SyncMetadata = {
  version: number;
  pending: boolean;
  conflicts: SyncConflict[];
};

export type SyncUpdate = SyncMetadata & { status: SyncState };

export type SyncPluginOptions = SyncStoreOptions & {
  createTransport: (bind: (namespace: string) => void) => SyncTransport;
};

/** One plugin per physical database. Models share its write transaction. */
export class SqliteSyncPlugin {
  readonly store: SyncStore;
  readonly #engine: SyncEngine;
  #write?: ChangeSession;

  constructor(
    sqlite: Sqlite3Static,
    private readonly db: Database,
    options: SyncPluginOptions,
  ) {
    this.store = new SyncStore(sqlite, db, options);
    this.#engine = new SyncEngine(
      this.store,
      options.createTransport((namespace) => this.store.bind(namespace)),
    );
  }

  metadata(): SyncMetadata {
    return {
      version: this.store.version,
      pending: this.store.pending,
      conflicts: this.store.conflicts,
    };
  }

  write(
    operation: () => void,
    describeConflict: (error: SyncConflictError) => string = (error) =>
      error.message,
  ) {
    this.db.transaction(() => {
      try {
        const bytes = this.db.savepoint(() => this.store.capture(operation));
        this.store.enqueue(bytes);
      } catch (error) {
        if (!(error instanceof SyncConflictError)) throw error;
        this.store.addConflict(describeConflict(error));
      }
    });
  }

  beginWrite() {
    if (this.#write) throw new Error("A write is already in progress.");
    this.db.exec("BEGIN");
    try {
      this.#write = this.store.beginCapture();
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  commitWrite() {
    const session = this.#write;
    if (!session) throw new Error("No write is in progress.");
    this.#write = undefined;
    try {
      this.db.exec("COMMIT");
    } catch (error) {
      this.store.cancelCapture(session);
      throw error;
    }
    const bytes = this.store.endCapture(session);
    this.store.enqueue(bytes);
  }

  abortWrite(detail?: string) {
    const session = this.#write;
    this.#write = undefined;
    try {
      this.db.exec("ROLLBACK");
    } finally {
      if (session) this.store.cancelCapture(session);
      if (detail !== undefined) this.store.addConflict(detail);
    }
  }

  run(report: (update: SyncUpdate) => void, credentials?: SyncCredentials) {
    return this.#engine.run(
      (status) => report({ ...this.metadata(), status }),
      credentials,
    );
  }

  bind(namespace: string) {
    this.store.bind(namespace);
  }

  authorize(session: SyncAuthorization) {
    this.#engine.authorize(session);
  }

  dismiss(id: number) {
    this.store.dismiss(id);
  }
}
