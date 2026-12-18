import { afterEach, expect, test } from "bun:test";
import sqlite3InitModule, { type Database } from "@sqlite.org/sqlite-wasm";
import { createDatabase } from "../../db/database";

const sqlite = await sqlite3InitModule();
const connections: Database[] = [];

function database() {
  const db = new sqlite.oo1.DB(":memory:");
  connections.push(db);
  return db;
}

function open(db: Database) {
  const database = createDatabase({ sqlite, db });
  return {
    model: database.models.workspace,
    store: database.plugins.sync.store,
  };
}

function workspace() {
  return open(database());
}

afterEach(() => {
  for (const db of connections.splice(0)) db.close();
});

test("migrates legacy pages and captures changes relative to the starter workspace", () => {
  const legacy = database();
  legacy.exec(`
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
  const local = open(legacy);
  const remote = workspace();
  const batch = local.store.stage("100", 1);
  if (!batch) throw new Error("Expected an import batch");

  remote.store.install(1, undefined, [{ ...batch, version: 1 }]);
  expect(remote.model.load()).toEqual(local.model.load());
  expect(remote.model.load().pages.map(({ id }) => id)).toEqual([
    "custom",
    "welcome",
  ]);
});

test("reopens an outbox and keeps the same upload candidate until acknowledged", () => {
  const db = database();
  const local = open(db);
  local.model.save({
    type: "rename",
    id: "welcome",
    previous: "Welcome",
    title: "One",
  });
  local.model.save({
    type: "rename",
    id: "welcome",
    previous: "One",
    title: "Two",
  });
  const staged = local.store.stage("100", 1);
  if (!staged) throw new Error("Expected a publish candidate");

  const reopened = open(db);
  expect(reopened.store.stage("100", 1)).toEqual(staged);
  reopened.model.save({
    type: "rename",
    id: "welcome",
    previous: "Two",
    title: "Three",
  });
  reopened.store.install(1, undefined, [staged]);

  expect(reopened.model.load().pages[0]?.title).toEqual("Three");
  const later = reopened.store.stage("101", 2);
  if (!later) throw new Error("Expected the later edit to remain queued");
  reopened.store.install(2, undefined, [later]);
  expect(reopened.store.pending).toBe(false);
  expect(reopened.store.conflicts).toEqual([]);
});

test("keeps independent edits and retains conflicting edits for review", () => {
  const remote = workspace();
  const local = workspace();
  remote.model.save({
    type: "rename",
    id: "getting-started",
    previous: "Getting started",
    title: "Published",
  });
  local.model.save({
    type: "rename",
    id: "getting-started",
    previous: "Getting started",
    title: "Local",
  });
  local.model.save({
    type: "rename",
    id: "welcome",
    previous: "Welcome",
    title: "Independent",
  });

  const batch = remote.store.stage("100", 1);
  if (!batch) throw new Error("Expected a publish candidate");
  local.store.install(1, undefined, [batch]);

  expect(local.model.load().pages.map(({ title }) => title)).toEqual([
    "Independent",
    "Published",
  ]);
  expect(local.store.conflicts[0]?.detail).toContain("Local");
  expect(local.store.pending).toBe(true);
});

test("recognizes an acknowledged batch after compaction and reconstructs a late joiner", () => {
  const local = workspace();
  const other = workspace();
  local.model.save({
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
      expect(local.model.load()).toEqual(other.model.load());
      expect(other.model.load().pages[0]?.title).toEqual(
        "Published before compaction",
      );
    } finally {
      snapshot.db.close();
    }
  } finally {
    initial.db.close();
  }
});

test("keeps a local document edit when another device renames the same page", () => {
  const local = workspace();
  const remote = workspace();
  const previous = local.model.load().documents.welcome;
  const document = [
    { type: "paragraph", content: "Edited on this device" },
  ] as const;
  local.model.save({
    type: "edit",
    id: "welcome",
    previous,
    document: [...document],
  });
  remote.model.save({
    type: "rename",
    id: "welcome",
    previous: "Welcome",
    title: "Published title",
  });
  const batch = remote.store.stage("100", 1);
  if (!batch) throw new Error("Expected a publish candidate");
  local.store.install(1, undefined, [batch]);

  expect(local.model.load().pages[0]?.title).toBe("Published title");
  expect(local.model.load().documents.welcome).toEqual([...document]);
  expect(local.store.conflicts).toEqual([]);
  expect(local.store.pending).toBe(true);
});

test("rebases a move atomically when two valid moves would create a cycle", () => {
  const local = workspace();
  const remote = workspace();
  remote.model.save({
    type: "create",
    page: { id: "other", title: "Other root", parentId: null },
  });
  const root = remote.store.stage("100", 1);
  if (!root) throw new Error("Expected a new root");
  remote.store.install(1, undefined, [root]);
  local.store.install(1, undefined, [root]);

  local.model.save({
    type: "move",
    id: "welcome",
    parentId: "other",
    siblingIds: ["welcome"],
  });
  remote.model.save({
    type: "move",
    id: "other",
    parentId: "welcome",
    siblingIds: ["getting-started", "other"],
  });
  const moved = remote.store.stage("101", 2);
  if (!moved) throw new Error("Expected a published move");
  remote.store.install(2, undefined, [moved]);
  local.store.install(2, undefined, [moved]);

  expect(local.model.load()).toEqual(remote.model.load());
  expect(local.store.conflicts).toHaveLength(1);
  expect(local.store.pending).toBe(false);
});

test("creates, edits and deletes a page subtree through the registered model", () => {
  const { model, store } = workspace();
  model.save({
    type: "create",
    page: { id: "parent", parentId: null, title: "Parent" },
  });
  model.save({
    type: "create",
    page: { id: "child", parentId: "parent", title: "Child" },
  });
  model.save({
    type: "edit",
    id: "child",
    document: [{ type: "paragraph", content: "Hello" }],
  });

  expect(model.load().documents.child).toEqual([
    { type: "paragraph", content: "Hello" },
  ]);
  model.save({ type: "delete", id: "parent" });
  expect(model.load().pages.map(({ id }) => id)).toEqual([
    "welcome",
    "getting-started",
  ]);
  expect(model.load().documents.child).toBeUndefined();
  expect(store.pending).toBe(true);
});
