import type { Database, Sqlite3Static } from "@sqlite.org/sqlite-wasm";

export type DatabaseContext = {
  sqlite: Sqlite3Static;
  db: Database;
};

export type ModelNotify = (event: string, payload?: unknown) => void;

export interface DatabaseModel {
  handle(
    action: string,
    payload: unknown,
    notify: ModelNotify,
  ): Promise<unknown> | unknown;
}

export type ModelRegistry = Record<string, DatabaseModel>;
