import type { Database } from "@sqlite.org/sqlite-wasm";
import { modelSchemas } from "../models";
import { SyncHttpTransport } from "../exapi/sync-transport";
import type { SyncPluginOptions } from "../../lib/sqlite-sync";

export const databaseConfig = {
  path: "/workspace.sqlite3",
  schemaVersion: 3,
  syncSchemaVersion: 1,
  models: modelSchemas,
};

export function seedDatabase(db: Database) {
  for (const model of databaseConfig.models) model.seed(db);
}

export const syncOptions: SyncPluginOptions = {
  schemaVersion: databaseConfig.syncSchemaVersion,
  seed: seedDatabase,
  validate: (db) => {
    for (const model of databaseConfig.models) model.validate(db);
  },
  createTransport: (bind) =>
    new SyncHttpTransport({
      onSession: (session) => bind(session.storageNamespace),
    }),
};
