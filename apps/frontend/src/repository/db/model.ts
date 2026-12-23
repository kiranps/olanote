import type { Database } from "@sqlite.org/sqlite-wasm";
import type { SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy";

export type DatabaseContext = {
  orm: SqliteRemoteDatabase;
  write<T>(operation: () => Promise<T>): Promise<T>;
};

export type ModelMigration = {
  version: number;
  apply(db: Database, previousVersion: number): void;
};

export type ModelSchema = {
  seed(db: Database): void;
  validate(db: Database): void;
  migrations: readonly ModelMigration[];
};
