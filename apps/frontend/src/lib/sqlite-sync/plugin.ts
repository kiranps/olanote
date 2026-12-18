import type { Database, Sqlite3Static } from "@sqlite.org/sqlite-wasm";
import { SyncConflictError } from "./changeset";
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
