import { afterEach, expect, test } from "bun:test";
import sqlite3InitModule, { type Database } from "@sqlite.org/sqlite-wasm";
import { SyncConflictError } from "./changeset";
import { crc32c, gunzip } from "./archive";
import type { SyncPluginOptions, SyncUpdate } from "./plugin";
import { SqliteSyncPlugin } from "./plugin";

const sqlite = await sqlite3InitModule();
const connections: Database[] = [];

function open(createTransport?: SyncPluginOptions["createTransport"]) {
  const db = new sqlite.oo1.DB(":memory:");
  connections.push(db);
  const seed = (target: Database) => {
    target.exec(`
      CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT;
      CREATE TABLE tags (id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;
    `);
  };
  seed(db);
  const unsupported = async () => {
    throw new Error("Unexpected remote request");
  };
  const plugin = new SqliteSyncPlugin(sqlite, db, {
    schemaVersion: 1,
    seed,
    createTransport:
      createTransport ??
      (() => ({
        signedOut: true,
        authenticated: false,
        login: unsupported,
        readManifest: unsupported,
        getObject: unsupported,
        putObject: unsupported,
      })),
  });
  return { db, plugin };
}

afterEach(() => {
  for (const db of connections.splice(0)) db.close();
});

test("captures writes across models using one database plugin", () => {
  const local = open();
  const remote = open();
  local.plugin.write(() => {
    local.db.exec("INSERT INTO notes VALUES ('n', 'hello')");
    local.db.exec("INSERT INTO tags VALUES ('t', 'work')");
  });

  expect(local.plugin.metadata().pending).toBe(true);
  const candidate = local.plugin.store.stage("generation", 1);
  if (!candidate) throw new Error("Expected a changeset");
  remote.plugin.store.install(1, undefined, [candidate]);
  expect(remote.db.selectValue("SELECT body FROM notes")).toBe("hello");
  expect(remote.db.selectValue("SELECT name FROM tags")).toBe("work");
  expect(remote.plugin.metadata().version).toBe(1);
});

test("rolls back model writes and records conflicts atomically", () => {
  const { db, plugin } = open();
  plugin.write(() => {
    db.exec("INSERT INTO notes VALUES ('n', 'hello')");
    throw new SyncConflictError("Conflicting edit");
  });

  expect(db.selectValue("SELECT count(*) FROM notes")).toBe(0);
  expect(plugin.metadata().pending).toBe(false);
  expect(plugin.metadata().conflicts[0]?.detail).toBe("Conflicting edit");

  expect(() =>
    plugin.write(() => {
      db.exec("INSERT INTO tags VALUES ('t', 'work')");
      throw new Error("Database failure");
    }),
  ).toThrow("Database failure");
  expect(db.selectValue("SELECT count(*) FROM tags")).toBe(0);
  expect(plugin.metadata().conflicts).toHaveLength(1);
});

test("synchronizes multiple tables and publishes database-level progress", async () => {
  const objects = new Map<
    string,
    { bytes: Uint8Array<ArrayBuffer>; generation: string }
  >();
  let generation = 0;
  const createTransport: SyncPluginOptions["createTransport"] = (bind) => {
    let authenticated = false;
    return {
      signedOut: false,
      get authenticated() {
        return authenticated;
      },
      async login() {
        bind("test/users/alice/app/workspace");
        authenticated = true;
      },
      async readManifest() {
        const manifest = objects.get("manifest.json");
        return manifest && { ...manifest, crc32c: crc32c(manifest.bytes) };
      },
      async getObject(key) {
        const object = objects.get(key);
        if (!object) throw new Error("Missing object");
        return gunzip(new Response(object.bytes));
      },
      async putObject(key, body, expectedGeneration = "0") {
        if ((objects.get(key)?.generation ?? "0") !== expectedGeneration)
          return false;
        objects.set(key, {
          bytes: new Uint8Array(await new Response(body).arrayBuffer()),
          generation: String(++generation),
        });
        return true;
      },
    };
  };

  const local = open(createTransport);
  const remote = open(createTransport);
  const credentials = { username: "alice", password: "test" };
  const progress: SyncUpdate[] = [];

  local.plugin.write(() => {
    local.db.exec("INSERT INTO notes VALUES ('n', 'hello')");
    local.db.exec("INSERT INTO tags VALUES ('t', 'work')");
  });
  await local.plugin.run((event) => progress.push(event), credentials);
  expect(progress[0]?.status.state).toBe("syncing");
  expect(progress.at(-1)).toMatchObject({
    status: { state: "synced" },
    version: 1,
    pending: false,
  });

  await remote.plugin.run(() => {}, credentials);
  expect(remote.db.selectValue("SELECT body FROM notes")).toBe("hello");
  expect(remote.db.selectValue("SELECT name FROM tags")).toBe("work");
});
