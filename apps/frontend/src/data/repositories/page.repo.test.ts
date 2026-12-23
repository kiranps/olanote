import { afterEach, expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { SQLocalDrizzle } from "sqlocal/drizzle";
import { migrate } from "../db/helpers/migrate";
import { PageRepository } from "./page.repo";

const connections: SQLocalDrizzle[] = [];

async function open() {
  const client = new SQLocalDrizzle({
    databasePath: ":memory:",
    onInit: (sql) => [sql`PRAGMA foreign_keys = ON`],
  });
  connections.push(client);
  const db = drizzle(client.driver, client.batchDriver);
  const statement = await Bun.file(
    new URL("../db/migrations/0000_pages.sql", import.meta.url),
  ).text();
  await migrate(client, db, { "./migrations/0000_pages.sql": statement });
  return { repository: new PageRepository(client, db), client, db, statement };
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
  const { repository, client, db, statement } = await open();
  const before = await repository.list();
  expect(before.map(({ id }) => id)).toEqual(["welcome", "getting-started"]);
  expect(before[0]?.document.length).toBeGreaterThan(0);
  await migrate(client, db, { "./migrations/0000_pages.sql": statement });
  expect(await repository.list()).toEqual(before);
  const records = await client.sql`SELECT created_at FROM __drizzle_migrations`;
  expect(records).toHaveLength(1);
});
