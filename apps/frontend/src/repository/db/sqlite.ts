import sqlite3InitModule, {
  type Database,
  type Sqlite3Static,
} from "@sqlite.org/sqlite-wasm";

export type OpenedDatabase = {
  sqlite: Sqlite3Static;
  db: Database;
};

export async function openOpfsDatabase(
  path = "/workspace.sqlite3",
): Promise<OpenedDatabase> {
  const sqlite = await sqlite3InitModule();
  if (!sqlite.oo1.OpfsDb) {
    throw new Error(
      "OPFS storage is unavailable. This app requires cross-origin isolation and a browser with OPFS support.",
    );
  }
  return { sqlite, db: new sqlite.oo1.OpfsDb(path) };
}
