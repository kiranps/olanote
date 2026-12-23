import type { Database } from "@sqlite.org/sqlite-wasm";
import { modelSchemas } from "../models";

export const databaseConfig = {
  path: "/workspace.sqlite3",
  schemaVersion: 3,
  models: modelSchemas,
};

export function seedDatabase(db: Database) {
  for (const model of databaseConfig.models) model.seed(db);
}
