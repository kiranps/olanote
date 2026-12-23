import { afterEach, expect, test } from "bun:test";
import sqlite3InitModule, {
  type Database,
  type Sqlite3Static,
} from "@sqlite.org/sqlite-wasm";
import { SQLocalProcessor } from "sqlocal";
import { drizzle, SQLocalDrizzle } from "sqlocal/drizzle";
import { SqliteSyncPlugin, SyncConflictError } from "../../../lib/sqlite-sync";
import { syncOptions } from "../../db/config";
import { OlaNoteMemoryDriver } from "../../db/driver";
import { migrateDatabase } from "../../db/migrations";
import type { DatabaseContext } from "../../db/model";
import { WorkspaceModel } from "./model";

const sqlite3InitModuleTyped =
  sqlite3InitModule as unknown as ConstructorParameters<
    typeof OlaNoteMemoryDriver
  >[0];
const connections: SQLocalDrizzle[] = [];

async function writeWithPlugin<T>(
  plugin: SqliteSyncPlugin,
  operation: () => Promise<T>,
  describeConflict?: (error: SyncConflictError) => string,
): Promise<T | undefined> {
  plugin.beginWrite();
  try {
    const result = await operation();
    plugin.commitWrite();
    return result;
  } catch (error) {
    if (error instanceof SyncConflictError) {
      plugin.abortWrite(describeConflict?.(error) ?? error.message);
      return undefined;
    }
    plugin.abortWrite();
    throw error;
  }
}

function attach(sqlite: Sqlite3Static, db: Database, sqlocal: SQLocalDrizzle) {
  db.exec("PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF");
  const plugin = new SqliteSyncPlugin(sqlite, db, syncOptions);
  migrateDatabase(sqlite, db, plugin.store);
  const orm = drizzle(sqlocal.driver);
  const context: DatabaseContext = {
    orm,
    write: (operation, describeConflict) =>
      writeWithPlugin(plugin, operation, describeConflict),
  };
  return {
    model: new WorkspaceModel(context),
    store: plugin.store,
    plugin,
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

function workspace() {
  return open();
}

afterEach(async () => {
  for (const sqlocal of connections.splice(0)) await sqlocal.destroy();
});

test("migrates legacy pages and captures changes relative to the starter workspace", async () => {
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
  const remote = await workspace();
  const batch = local.store.stage("100", 1);
  if (!batch) throw new Error("Expected an import batch");

  remote.store.install(1, undefined, [{ ...batch, version: 1 }]);
  expect(await remote.model.load()).toEqual(await local.model.load());
  expect((await remote.model.load()).pages.map(({ id }) => id)).toEqual([
    "custom",
    "welcome",
  ]);
});

test("reopens an outbox and keeps the same upload candidate until acknowledged", async () => {
  const local = await open();
  await local.model.save({
    type: "rename",
    id: "welcome",
    previous: "Welcome",
    title: "One",
  });
  await local.model.save({
    type: "rename",
    id: "welcome",
    previous: "One",
    title: "Two",
  });
  const staged = local.store.stage("100", 1);
  if (!staged) throw new Error("Expected a publish candidate");

  const reopened = attach(local.sqlite, local.db, local.sqlocal);
  expect(reopened.store.stage("100", 1)).toEqual(staged);
  await reopened.model.save({
    type: "rename",
    id: "welcome",
    previous: "Two",
    title: "Three",
  });
  reopened.store.install(1, undefined, [staged]);

  expect((await reopened.model.load()).pages[0]?.title).toEqual("Three");
  const later = reopened.store.stage("101", 2);
  if (!later) throw new Error("Expected the later edit to remain queued");
  reopened.store.install(2, undefined, [later]);
  expect(reopened.store.pending).toBe(false);
  expect(reopened.store.conflicts).toEqual([]);
});

test("keeps independent edits and retains conflicting edits for review", async () => {
  const remote = await workspace();
  const local = await workspace();
  await remote.model.save({
    type: "rename",
    id: "getting-started",
    previous: "Getting started",
    title: "Published",
  });
  await local.model.save({
    type: "rename",
    id: "getting-started",
    previous: "Getting started",
    title: "Local",
  });
  await local.model.save({
    type: "rename",
    id: "welcome",
    previous: "Welcome",
    title: "Independent",
  });

  const batch = remote.store.stage("100", 1);
  if (!batch) throw new Error("Expected a publish candidate");
  local.store.install(1, undefined, [batch]);

  expect((await local.model.load()).pages.map(({ title }) => title)).toEqual([
    "Independent",
    "Published",
  ]);
  expect(local.store.conflicts[0]?.detail).toContain("Local");
  expect(local.store.pending).toBe(true);
});

test("recognizes an acknowledged batch after compaction and reconstructs a late joiner", async () => {
  const local = await workspace();
  const other = await workspace();
  await local.model.save({
    type: "rename",
    id: "welcome",
    previous: "Welcome",
    title: "Published before compaction",
  });
  const candidate = local.store.stage("100", 1);
  if (!candidate) throw new Error("Expected a publish candidate");

  const initial = other.store.openSnapshot(
    other.store.initialSnapshot(),
    0,
    true,
  );
  try {
    const compacted = other.store.checkpoint(initial, [candidate]);
    const snapshot = other.store.openSnapshot(compacted, 1);
    try {
      local.store.install(1, snapshot, []);
      other.store.install(1, snapshot, []);
      expect(local.store.pending).toBe(false);
      expect(local.store.conflicts).toEqual([]);
      expect(await local.model.load()).toEqual(await other.model.load());
      expect((await other.model.load()).pages[0]?.title).toEqual(
        "Published before compaction",
      );
    } finally {
      snapshot.db.close();
    }
  } finally {
    initial.db.close();
  }
});

test("keeps a local document edit when another device renames the same page", async () => {
  const local = await workspace();
  const remote = await workspace();
  const previous = (await local.model.load()).documents.welcome;
  const document = [
    { type: "paragraph", content: "Edited on this device" },
  ] as const;
  await local.model.save({
    type: "edit",
    id: "welcome",
    previous,
    document: [...document],
  });
  await remote.model.save({
    type: "rename",
    id: "welcome",
    previous: "Welcome",
    title: "Published title",
  });
  const batch = remote.store.stage("100", 1);
  if (!batch) throw new Error("Expected a publish candidate");
  local.store.install(1, undefined, [batch]);

  expect((await local.model.load()).pages[0]?.title).toBe("Published title");
  expect((await local.model.load()).documents.welcome).toEqual([...document]);
  expect(local.store.conflicts).toEqual([]);
  expect(local.store.pending).toBe(true);
});

test("rebases a move atomically when two valid moves would create a cycle", async () => {
  const local = await workspace();
  const remote = await workspace();
  await remote.model.save({
    type: "create",
    page: { id: "other", title: "Other root", parentId: null },
  });
  const root = remote.store.stage("100", 1);
  if (!root) throw new Error("Expected a new root");
  remote.store.install(1, undefined, [root]);
  local.store.install(1, undefined, [root]);

  await local.model.save({
    type: "move",
    id: "welcome",
    parentId: "other",
    siblingIds: ["welcome"],
  });
  await remote.model.save({
    type: "move",
    id: "other",
    parentId: "welcome",
    siblingIds: ["getting-started", "other"],
  });
  const moved = remote.store.stage("101", 2);
  if (!moved) throw new Error("Expected a published move");
  remote.store.install(2, undefined, [moved]);
  local.store.install(2, undefined, [moved]);

  expect(await local.model.load()).toEqual(await remote.model.load());
  expect(local.store.conflicts).toHaveLength(1);
  expect(local.store.pending).toBe(false);
});

test("creates, edits and deletes a page subtree through the registered model", async () => {
  const { model, store } = await workspace();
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
  expect(store.pending).toBe(true);
});
