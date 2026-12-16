import { afterEach, expect, test } from "bun:test";
import sqlite3InitModule, { type Database } from "@sqlite.org/sqlite-wasm";
import { WorkspaceDb } from "./workspace-db";

const sqlite = await sqlite3InitModule();
const connections: Database[] = [];

function database() {
  const db = new sqlite.oo1.DB(":memory:");
  connections.push(db);
  return db;
}

function workspace() {
  return new WorkspaceDb(sqlite, database());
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
  const local = new WorkspaceDb(sqlite, legacy);
  const remote = workspace();
  const batch = local.stage("100", 1);
  if (!batch) throw new Error("Expected an import batch");

  remote.install(1, undefined, [{ ...batch, version: 1 }]);
  expect(remote.read()).toEqual(local.read());
  expect(remote.read().pages.map(({ id }) => id)).toEqual([
    "custom",
    "welcome",
  ]);
});

test("reopens an outbox and keeps the same upload candidate until acknowledged", () => {
  const db = database();
  const local = new WorkspaceDb(sqlite, db);
  local.save({
    type: "rename",
    id: "welcome",
    previous: "Welcome",
    title: "One",
  });
  local.save({ type: "rename", id: "welcome", previous: "One", title: "Two" });
  const staged = local.stage("100", 1);
  if (!staged) throw new Error("Expected a publish candidate");

  const reopened = new WorkspaceDb(sqlite, db);
  expect(reopened.stage("100", 1)).toEqual(staged);
  reopened.save({
    type: "rename",
    id: "welcome",
    previous: "Two",
    title: "Three",
  });
  reopened.install(1, undefined, [staged]);

  expect(reopened.read().pages[0]?.title).toEqual("Three");
  const later = reopened.stage("101", 2);
  if (!later) throw new Error("Expected the later edit to remain queued");
  reopened.install(2, undefined, [later]);
  expect(reopened.pending).toBe(false);
  expect(reopened.conflicts).toEqual([]);
});

test("keeps independent edits and retains conflicting edits for review", () => {
  const remote = workspace();
  const local = workspace();
  remote.save({
    type: "rename",
    id: "getting-started",
    previous: "Getting started",
    title: "Published",
  });
  local.save({
    type: "rename",
    id: "getting-started",
    previous: "Getting started",
    title: "Local",
  });
  local.save({
    type: "rename",
    id: "welcome",
    previous: "Welcome",
    title: "Independent",
  });

  const batch = remote.stage("100", 1);
  if (!batch) throw new Error("Expected a publish candidate");
  local.install(1, undefined, [batch]);

  expect(local.read().pages.map(({ title }) => title)).toEqual([
    "Independent",
    "Published",
  ]);
  expect(local.conflicts[0]?.detail).toContain("Local");
  expect(local.pending).toBe(true);
});

test("recognizes an acknowledged batch after compaction and reconstructs a late joiner", () => {
  const local = workspace();
  const other = workspace();
  local.save({
    type: "rename",
    id: "welcome",
    previous: "Welcome",
    title: "Published before compaction",
  });
  const candidate = local.stage("100", 1);
  if (!candidate) throw new Error("Expected a publish candidate");

  const initial = other.openSnapshot(other.initialSnapshot(), 0, true);
  try {
    const compacted = other.checkpoint(initial, [candidate]);
    const snapshot = other.openSnapshot(compacted, 1);
    try {
      local.install(1, snapshot, []);
      other.install(1, snapshot, []);
      expect(local.pending).toBe(false);
      expect(local.conflicts).toEqual([]);
      expect(local.read()).toEqual(other.read());
      expect(other.read().pages[0]?.title).toEqual(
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
  const previous = local.read().documents.welcome;
  const document = [
    { type: "paragraph", content: "Edited on this device" },
  ] as const;
  local.save({
    type: "edit",
    id: "welcome",
    previous,
    document: [...document],
  });
  remote.save({
    type: "rename",
    id: "welcome",
    previous: "Welcome",
    title: "Published title",
  });
  const batch = remote.stage("100", 1);
  if (!batch) throw new Error("Expected a publish candidate");
  local.install(1, undefined, [batch]);

  expect(local.read().pages[0]?.title).toBe("Published title");
  expect(local.read().documents.welcome).toEqual([...document]);
  expect(local.conflicts).toEqual([]);
  expect(local.pending).toBe(true);
});

test("rebases a move atomically when two valid moves would create a cycle", () => {
  const local = workspace();
  const remote = workspace();
  remote.save({
    type: "create",
    page: { id: "other", title: "Other root", parentId: null },
  });
  const root = remote.stage("100", 1);
  if (!root) throw new Error("Expected a new root");
  remote.install(1, undefined, [root]);
  local.install(1, undefined, [root]);

  local.save({
    type: "move",
    id: "welcome",
    parentId: "other",
    siblingIds: ["welcome"],
  });
  remote.save({
    type: "move",
    id: "other",
    parentId: "welcome",
    siblingIds: ["getting-started", "other"],
  });
  const moved = remote.stage("101", 2);
  if (!moved) throw new Error("Expected a published move");
  remote.install(2, undefined, [moved]);
  local.install(2, undefined, [moved]);

  expect(local.read()).toEqual(remote.read());
  expect(local.conflicts).toHaveLength(1);
  expect(local.pending).toBe(false);
});
