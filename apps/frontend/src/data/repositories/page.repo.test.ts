import { afterEach, expect, test } from "bun:test";
import sqlite3InitModule from "@sqliteai/sqlite-wasm";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import {
  SQLocalProcessor,
  SQLiteMemoryDriver,
  type Sqlite3InitModule,
} from "sqlocal";
import { SQLocalDrizzle } from "sqlocal/drizzle";
import { migrate } from "../db/helpers/migrate";
import journal from "../db/migrations/meta/_journal.json";
import { PageRepository } from "./page.repo";

const connections: SQLocalDrizzle[] = [];

async function migrations() {
  return {
    "./migrations/0000_pages.sql": await Bun.file(
      new URL("../db/migrations/0000_pages.sql", import.meta.url),
    ).text(),
    "./migrations/0001_pages_sync_defaults.sql": await Bun.file(
      new URL("../db/migrations/0001_pages_sync_defaults.sql", import.meta.url),
    ).text(),
  };
}

async function open() {
  const client = new SQLocalDrizzle({
    databasePath: ":memory:",
    onInit: (sql) => [sql`PRAGMA foreign_keys = ON`],
  });
  connections.push(client);
  const db = drizzle(client.driver, client.batchDriver);
  const statements = await migrations();
  await migrate(client, db, statements);
  return { repository: new PageRepository(client, db), client, db, statements };
}

afterEach(async () => {
  for (const client of connections.splice(0)) await client.destroy();
});

test("creates, edits, moves, and deletes pages", async () => {
  const { repository } = await open();
  await repository.create({
    id: "parent",
    parentId: null,
    title: "Parent",
    document: [],
    sortOrder: 3,
  });
  await repository.create({
    id: "child",
    parentId: "parent",
    title: "Child",
    document: [],
    sortOrder: 4,
  });
  await repository.update("child", {
    document: [{ type: "paragraph", content: "Hello" }],
  });
  expect((await repository.get("child"))?.document).toEqual([
    { type: "paragraph", content: "Hello" },
  ]);
  await repository.move("child", null, ["welcome", "parent", "child"]);
  expect((await repository.get("child"))?.parentId).toBeNull();
  await repository.move("child", "parent", ["child"]);
  await repository.delete("parent");
  expect((await repository.list()).map(({ id }) => id)).toEqual([
    "welcome",
    "getting-started",
  ]);
  expect(await repository.get("child")).toBeUndefined();
});

test("rejects a move that would create a cycle", async () => {
  const { repository } = await open();
  await expect(
    repository.move("welcome", "getting-started", ["welcome"]),
  ).rejects.toThrow("invalid page tree");
  expect((await repository.get("welcome"))?.parentId).toBeNull();
});

test("rolls back a write that fails validation", async () => {
  const { repository } = await open();
  await repository.create({
    id: "parent",
    parentId: null,
    title: "Parent",
    document: [],
    sortOrder: 3,
  });
  await expect(
    repository.update(
      "parent",
      { document: [{ type: "paragraph", content: "Edited" }] },
      { document: [{ type: "paragraph", content: "Stale" }] },
    ),
  ).rejects.toThrow("parent");
  expect((await repository.get("parent"))?.document).toEqual([]);
});

test("initial migration records its execution and seeds pages once", async () => {
  const { repository, client, db, statements } = await open();
  const before = await repository.list();
  expect(before.map(({ id }) => id)).toEqual(["welcome", "getting-started"]);
  expect(before[0]?.document.length).toBeGreaterThan(0);
  await migrate(client, db, statements);
  expect(await repository.list()).toEqual(before);
  const records = await client.sql`SELECT created_at FROM __drizzle_migrations`;
  expect(records).toHaveLength(2);
});

test("adds sync defaults without discarding existing changes and applies new pages", async () => {
  const sqlite = await sqlite3InitModule();
  const client = new SQLocalDrizzle({
    databasePath: ":memory:",
    processor: new SQLocalProcessor(
      new SQLiteMemoryDriver(
        (async () => sqlite) as unknown as Sqlite3InitModule,
      ),
    ),
    onInit: (sql) => [sql`PRAGMA foreign_keys = ON`],
  });
  connections.push(client);
  const db = drizzle(client.driver, client.batchDriver);
  const statements = await migrations();
  const original = statements["./migrations/0000_pages.sql"];
  await client.sql(original);
  await client.sql`CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL)`;
  const initialMigration = journal.entries[0];
  if (!initialMigration) throw new Error("Missing initial migration");
  await client.sql`INSERT INTO __drizzle_migrations (created_at) VALUES (${initialMigration.when})`;
  await client.sql`SELECT cloudsync_init('pages', 'cls', 2)`;
  await client.sql`INSERT INTO pages VALUES ('parent', NULL, 'Parent', '[]', 1)`;
  await client.sql`INSERT INTO pages VALUES ('child', 'parent', 'Child', '[]', 2)`;
  await client.sql`INSERT INTO pages VALUES ('deleted', NULL, 'Deleted', '[]', 3)`;
  await client.sql`DELETE FROM pages WHERE id = 'deleted'`;
  const changes = () =>
    client.sql`SELECT * FROM pages_cloudsync ORDER BY pk, col_name`;
  const before = await changes();
  const repository = new PageRepository(client, db);
  const pagesBefore = await repository.list();
  await migrate(client, db, statements);
  await client.sql`SELECT cloudsync_init('pages', 'cls')`;
  expect(await changes()).toEqual(before);
  expect(await repository.list()).toEqual(pagesBefore);

  const remote = new sqlite.oo1.DB(":memory:", "c");
  try {
    remote.exec(original);
    remote.exec("SELECT cloudsync_init('pages', 'cls', 2)");
    remote.exec(
      "INSERT INTO pages VALUES ('incoming', NULL, 'Initial', '[]', 3)",
    );
    remote.exec("UPDATE pages SET title = 'Edited' WHERE id = 'incoming'");
    const payload = remote.exec({
      sql: `SELECT cloudsync_payload_encode(tbl, pk, col_name, col_value, col_version, db_version, site_id, cl, seq) FROM cloudsync_changes`,
      returnValue: "resultRows",
    })[0]?.[0] as Uint8Array;
    await client.transaction(async (tx) => {
      await tx.sql`PRAGMA defer_foreign_keys = ON`;
      await tx.sql`SELECT cloudsync_payload_apply(${payload})`;
    });
    expect(await repository.get("incoming")).toEqual({
      id: "incoming",
      parentId: null,
      title: "Edited",
      document: [],
      sortOrder: 3,
    });
  } finally {
    remote.close();
  }
});
