import { afterEach, expect, test } from "bun:test";
import sqlite3InitModule, {
  type Database,
  type Sqlite3Static,
} from "@sqlite.org/sqlite-wasm";
import { SQLocalProcessor } from "sqlocal";
import { drizzle, SQLocalDrizzle } from "sqlocal/drizzle";
import { OlaNoteMemoryDriver } from "../../db/driver";
import { migrateDatabase } from "../../db/migrations";
import type { DatabaseContext } from "../../db/model";
import { WorkspaceModel } from "./model";

const sqlite3InitModuleTyped =
  sqlite3InitModule as unknown as ConstructorParameters<
    typeof OlaNoteMemoryDriver
  >[0];
const connections: SQLocalDrizzle[] = [];

async function writeWithTransaction<T>(
  db: Database,
  operation: () => Promise<T>,
): Promise<T> {
  db.exec("BEGIN");
  try {
    const result = await operation();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function attach(sqlite: Sqlite3Static, db: Database, sqlocal: SQLocalDrizzle) {
  db.exec("PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF");
  migrateDatabase(db);
  const orm = drizzle(sqlocal.driver);
  const context: DatabaseContext = {
    orm,
    write: (operation) => writeWithTransaction(db, operation),
  };
  return {
    model: new WorkspaceModel(context),
    sqlite,
    db,
    sqlocal,
  };
}

async function open(legacy?: (db: Database) => void) {
  const driver = new OlaNoteMemoryDriver(sqlite3InitModuleTyped);
  let initialized!: () => void;
  let failed!: (error: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => {
    initialized = resolve;
    failed = reject;
  });
  driver.onReady = () => initialized();
  driver.onInitError = failed;
  const processor = new SQLocalProcessor(driver);
  const sqlocal = new SQLocalDrizzle({ databasePath: ":memory:", processor });
  connections.push(sqlocal);
  await ready;
  const sqlite = driver.rawSqlite;
  const db = driver.rawDb;
  if (!sqlite || !db) throw new Error("Expected an initialized database.");
  legacy?.(db);
  return attach(sqlite, db, sqlocal);
}

afterEach(async () => {
  for (const sqlocal of connections.splice(0)) await sqlocal.destroy();
});

test("migrates legacy pages into the current schema", async () => {
  const local = await open((db) => {
    db.exec(`
      CREATE TABLE pages (
        position INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL,
        parent_id TEXT REFERENCES pages(id), title TEXT NOT NULL, document TEXT NOT NULL,
        sort_order INTEGER NOT NULL
      );
      INSERT INTO pages VALUES
        (10, 'custom', 'welcome', 'First child', '[]', 1),
        (20, 'welcome', NULL, 'Renamed', '[]', 2);
      PRAGMA user_version = 2;
    `);
  });
  const workspace = await local.model.load();
  expect(workspace.pages.map(({ id }) => id)).toEqual(["custom", "welcome"]);
  expect(workspace.pages.map(({ title }) => title)).toEqual([
    "First child",
    "Renamed",
  ]);
});

test("creates, edits and deletes a page subtree through the registered model", async () => {
  const { model } = await open();
  await model.save({
    type: "create",
    page: { id: "parent", parentId: null, title: "Parent" },
  });
  await model.save({
    type: "create",
    page: { id: "child", parentId: "parent", title: "Child" },
  });
  await model.save({
    type: "edit",
    id: "child",
    document: [{ type: "paragraph", content: "Hello" }],
  });

  expect((await model.load()).documents.child).toEqual([
    { type: "paragraph", content: "Hello" },
  ]);
  await model.save({ type: "delete", id: "parent" });
  expect((await model.load()).pages.map(({ id }) => id)).toEqual([
    "welcome",
    "getting-started",
  ]);
  expect((await model.load()).documents.child).toBeUndefined();
});

test("rejects a move that would create a cycle", async () => {
  const { model } = await open();
  await expect(
    model.save({
      type: "move",
      id: "welcome",
      parentId: "getting-started",
      siblingIds: ["welcome"],
    }),
  ).rejects.toThrow("invalid page tree");
  expect(
    (await model.load()).pages.find((page) => page.id === "welcome"),
  ).toEqual({
    id: "welcome",
    parentId: null,
    title: "Welcome",
  });
});

test("rolls back a write that fails validation", async () => {
  const { model } = await open();
  await model.save({
    type: "create",
    page: { id: "parent", parentId: null, title: "Parent" },
  });
  await expect(
    model.save({
      type: "edit",
      id: "parent",
      document: [{ type: "paragraph", content: "Edited" }],
      previous: [{ type: "paragraph", content: "Stale" }],
    }),
  ).rejects.toThrow("parent");
  expect((await model.load()).documents.parent).toBeUndefined();
});
