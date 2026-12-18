import type { Database, Sqlite3Static } from "@sqlite.org/sqlite-wasm";
import type { SyncStore } from "../../lib/sqlite-sync";
import { databaseConfig, seedDatabase } from "./config";

export function migrateDatabase(
  sqlite: Sqlite3Static,
  db: Database,
  store: SyncStore,
) {
  const version = Number(db.selectValue("PRAGMA user_version"));
  if (version === databaseConfig.schemaVersion) return;
  if (
    !Number.isInteger(version) ||
    version < 0 ||
    version > databaseConfig.schemaVersion
  ) {
    throw new Error(`Unsupported workspace schema version: ${version}`);
  }

  db.transaction(() => {
    db.exec("PRAGMA defer_foreign_keys = ON");
    if (version === 0) {
      seedDatabase(db);
    } else {
      const migrations = databaseConfig.models.flatMap(
        (model) => model.migrations,
      );
      const versions = [
        ...new Set(migrations.map((migration) => migration.version)),
      ]
        .filter(
          (target) =>
            target > version && target <= databaseConfig.schemaVersion,
        )
        .sort((left, right) => left - right);
      let previous = version;
      for (const target of versions) {
        for (const migration of migrations) {
          if (migration.version === target) migration.apply(db, previous);
        }
        previous = target;
      }
      if (previous !== databaseConfig.schemaVersion) {
        throw new Error(`No migration path from database version ${version}.`);
      }

      // Legacy databases predate the sync outbox. Import their existing data
      // as changes relative to the same baseline used by a new replica.
      if (version < 3) {
        const baseline = new sqlite.oo1.DB(":memory:");
        try {
          seedDatabase(baseline);
          const bytes = store.capture(() => {
            for (const model of databaseConfig.models) model.copy(db, baseline);
          }, baseline);
          store.enqueue(bytes);
        } finally {
          baseline.close();
        }
      }
    }
    db.exec(`PRAGMA user_version = ${databaseConfig.schemaVersion}`);
  });
}
