import { expect, spyOn, test } from "bun:test";
import sqlite3InitModule from "@sqliteai/sqlite-wasm";
import {
  SQLocalProcessor,
  SQLiteMemoryDriver,
  type Sqlite3InitModule,
} from "sqlocal";
import { SQLocalDrizzle } from "sqlocal/drizzle";
import { initializeSync, syncRemote } from "./index";

test("sync exchanges changes and commits checkpoints only after a successful apply", async () => {
  const sqlite = await sqlite3InitModule();
  const remote = new sqlite.oo1.DB(":memory:", "c");
  const connected = Promise.withResolvers<void>();
  const client = new SQLocalDrizzle({
    databasePath: ":memory:",
    processor: new SQLocalProcessor(
      new SQLiteMemoryDriver(
        (async () => sqlite) as unknown as Sqlite3InitModule,
      ),
    ),
    onConnect: () => connected.resolve(),
  });
  const fetchMock = spyOn(globalThis, "fetch");
  const endpoint = "https://example.test/api/sync";
  function mockExchange(handler: (request: Request) => Promise<Response>) {
    fetchMock.mockImplementationOnce(
      Object.assign(
        (
          input: Parameters<typeof fetch>[0],
          options?: Parameters<typeof fetch>[1],
        ) => handler(new Request(input, options)),
        { preconnect: fetch.preconnect },
      ),
    );
  }

  try {
    await connected.promise;
    const schema =
      "CREATE TABLE notes (id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL DEFAULT '')";
    await client.sql(schema);
    await initializeSync(client, "notes");
    await client.sql`INSERT INTO notes VALUES ('local', 'Local')`;
    remote.exec(schema);
    remote.exec("SELECT cloudsync_init('notes')");
    remote.exec("INSERT INTO notes VALUES ('remote', 'Remote')");
    const incoming = remote.exec({
      sql: `SELECT cloudsync_payload_encode(tbl, pk, col_name, col_value, col_version, db_version, site_id, cl, seq) FROM cloudsync_changes`,
      returnValue: "resultRows",
    })[0]?.[0] as Uint8Array;
    const checkpoints = () =>
      client.sql`SELECT push_version, pull_version FROM custom_sync_checkpoints`;

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(syncRemote(client, endpoint)).rejects.toThrow("HTTP 503");
    expect(await checkpoints()).toEqual([]);

    fetchMock.mockResolvedValueOnce(new Response(null));
    await expect(syncRemote(client, endpoint)).rejects.toThrow(
      "Invalid remote sync version",
    );
    expect(await checkpoints()).toEqual([]);

    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2]), {
        headers: { "X-Sync-Version": "1" },
      }),
    );
    await expect(syncRemote(client, endpoint)).rejects.toThrow();
    expect(await checkpoints()).toEqual([]);

    const [before] = await client.sql<{
      version: number;
    }>`SELECT cloudsync_db_version() AS version`;
    mockExchange(async (request) => {
      expect(new URL(request.url).searchParams.get("since")).toBe("0");
      const outgoing = new Uint8Array(await request.arrayBuffer());
      expect(outgoing.length).toBeGreaterThan(0);
      remote.exec({
        sql: "SELECT cloudsync_payload_apply(?)",
        bind: [outgoing],
      });
      // A local edit during the exchange must remain eligible for the next push.
      await client.sql`UPDATE notes SET title = 'Edited' WHERE id = 'local'`;
      return new Response(new Uint8Array(incoming), {
        headers: { "X-Sync-Version": "1" },
      });
    });
    await syncRemote(client, endpoint);
    expect(
      await client.sql`SELECT title FROM notes WHERE id = 'remote'`,
    ).toEqual([{ title: "Remote" }]);
    expect(
      remote.exec({
        sql: "SELECT title FROM notes WHERE id = 'local'",
        returnValue: "resultRows",
      }),
    ).toEqual([["Local"]]);
    expect(await checkpoints()).toEqual([
      { push_version: before?.version, pull_version: 1 },
    ]);
    await client.sql`ALTER TABLE custom_sync_checkpoints RENAME TO __sync_checkpoints`;

    mockExchange(async (request) => {
      expect(new URL(request.url).searchParams.get("since")).toBe("1");
      remote.exec({
        sql: "SELECT cloudsync_payload_apply(?)",
        bind: [new Uint8Array(await request.arrayBuffer())],
      });
      return new Response(null, { headers: { "X-Sync-Version": "2" } });
    });
    await syncRemote(client, endpoint);
    expect(
      remote.exec({
        sql: "SELECT title FROM notes WHERE id = 'local'",
        returnValue: "resultRows",
      }),
    ).toEqual([["Edited"]]);
    expect(await checkpoints()).toMatchObject([{ pull_version: 2 }]);

    mockExchange(async (request) => {
      expect(new URL(request.url).searchParams.get("since")).toBe("2");
      expect((await request.arrayBuffer()).byteLength).toBe(0);
      return new Response(null, { headers: { "X-Sync-Version": "2" } });
    });
    await syncRemote(client, endpoint);

    // A checkpoint from a previous connection may exceed the durable version
    // after applying a payload that contained no new changes.
    await client.sql`UPDATE custom_sync_checkpoints SET push_version = 1000`;
    mockExchange(async (request) => {
      expect((await request.arrayBuffer()).byteLength).toBeGreaterThan(0);
      return new Response(null, { headers: { "X-Sync-Version": "2" } });
    });
    await syncRemote(client, endpoint);
    const [durable] = await client.sql<{ version: number }>`
      SELECT COALESCE(MAX(db_version), 0) AS version FROM cloudsync_changes
    `;
    expect(await checkpoints()).toMatchObject([
      { push_version: durable?.version },
    ]);
  } finally {
    fetchMock.mockRestore();
    await client.destroy();
    remote.close();
  }
});
