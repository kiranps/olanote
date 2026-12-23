import { afterEach, expect, test } from "bun:test";
import { SQLocalDrizzle } from "sqlocal/drizzle";
import { migrate } from "../db";
import { WorkspaceRepository } from "./workspace.repo";

const connections: SQLocalDrizzle[] = [];

async function open() {
  const client = new SQLocalDrizzle({
    databasePath: ":memory:",
    onInit: (sql) => [sql`PRAGMA foreign_keys = ON`],
  });
  connections.push(client);
  const statement = await Bun.file(
    new URL("../db/migrations/0000_workspace.sql", import.meta.url),
  ).text();
  await migrate(client, { "./migrations/0000_workspace.sql": statement });
  return { repository: new WorkspaceRepository(client) };
}

afterEach(async () => {
  for (const client of connections.splice(0)) await client.destroy();
});

test("creates, edits and deletes a page subtree through the registered repository", async () => {
  const { repository } = await open();
  await repository.save({
    type: "create",
    page: { id: "parent", parentId: null, title: "Parent" },
  });
  await repository.save({
    type: "create",
    page: { id: "child", parentId: "parent", title: "Child" },
  });
  await repository.save({
    type: "edit",
    id: "child",
    document: [{ type: "paragraph", content: "Hello" }],
  });

  expect((await repository.load()).documents.child).toEqual([
    { type: "paragraph", content: "Hello" },
  ]);
  await repository.save({ type: "delete", id: "parent" });
  expect((await repository.load()).pages.map(({ id }) => id)).toEqual([
    "welcome",
    "getting-started",
  ]);
  expect((await repository.load()).documents.child).toBeUndefined();
});

test("rejects a move that would create a cycle", async () => {
  const { repository } = await open();
  await expect(
    repository.save({
      type: "move",
      id: "welcome",
      parentId: "getting-started",
      siblingIds: ["welcome"],
    }),
  ).rejects.toThrow("invalid page tree");
  expect(
    (await repository.load()).pages.find((page) => page.id === "welcome"),
  ).toEqual({
    id: "welcome",
    parentId: null,
    title: "Welcome",
  });
});

test("rolls back a write that fails validation", async () => {
  const { repository } = await open();
  await repository.save({
    type: "create",
    page: { id: "parent", parentId: null, title: "Parent" },
  });
  await expect(
    repository.save({
      type: "edit",
      id: "parent",
      document: [{ type: "paragraph", content: "Edited" }],
      previous: [{ type: "paragraph", content: "Stale" }],
    }),
  ).rejects.toThrow("parent");
  expect((await repository.load()).documents.parent).toBeUndefined();
});
