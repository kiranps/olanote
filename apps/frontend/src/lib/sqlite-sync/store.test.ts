import { afterEach, expect, test } from "bun:test";
import sqlite3InitModule, { type Database } from "@sqlite.org/sqlite-wasm";
import { SyncStore } from "./store";

const sqlite = await sqlite3InitModule();
const connections: Database[] = [];

function open() {
  const db = new sqlite.oo1.DB(":memory:");
  connections.push(db);
  const seed = (target: Database) => {
    target.exec(`
      CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT;
      INSERT INTO notes VALUES ('a', 'one');
    `);
  };
  seed(db);
  const store = new SyncStore(sqlite, db, {
    schemaVersion: 1,
    seed,
  });
  return { db, store };
}

afterEach(() => {
  for (const db of connections.splice(0)) db.close();
});

test("syncs arbitrary user tables without schema knowledge", () => {
  const local = open();
  const remote = open();
  const bytes = local.store.capture(() => {
    local.db.exec("UPDATE notes SET body = 'two' WHERE id = 'a'");
    local.store.addConflict("ignored");
  });
  local.store.enqueue(bytes);
  const candidate = local.store.stage("gen", 1);
  if (!candidate) throw new Error("Expected a candidate");

  const snapshot = remote.store.openSnapshot(
    remote.store.initialSnapshot(),
    0,
    true,
  );
  const compacted = remote.store.checkpoint(snapshot, [candidate]);
  snapshot.close();
  const restored = remote.store.openSnapshot(compacted, 1);
  remote.store.install(1, restored, []);
  restored.close();

  expect(remote.db.selectValue("SELECT body FROM notes WHERE id = 'a'")).toBe(
    "two",
  );
});

test("keeps sync metadata out of user changesets", () => {
  const local = open();
  const bytes = local.store.capture(() => {
    local.db.exec("UPDATE notes SET body = 'two' WHERE id = 'a'");
    local.store.addConflict("internal");
  });
  local.store.enqueue(bytes);
  const candidate = local.store.stage("gen", 1);
  if (!candidate) throw new Error("Expected a candidate");

  const remote = open();
  remote.store.install(1, undefined, [candidate]);
  expect(remote.db.selectValue("SELECT body FROM notes WHERE id = 'a'")).toBe(
    "two",
  );
  expect(remote.store.conflicts).toEqual([]);
});
