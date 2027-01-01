import { expect, spyOn, test } from "bun:test";
import sqlite3InitModule from "@sqliteai/sqlite-wasm";
import {
  SQLocalProcessor,
  SQLiteMemoryDriver,
  type Sqlite3InitModule,
} from "sqlocal";
import { SQLocalDrizzle } from "sqlocal/drizzle";
import { SNAPSHOT_INTERVAL, deltaKey, snapshotKey, syncWithGcs } from "./gcs-sync";
import { initializeSync } from "./index";

type StoredObject = {
  generation: number;
  bytes: Uint8Array;
};

function createFakeGcs() {
  const objects = new Map<string, StoredObject>();
  let nextGen = 1;
  const presignCalls: Array<{ method: string; key: string }> = [];
  const syncCalls: string[] = [];

  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
      ) => {
        const req = new Request(input, init);
        const url = new URL(req.url);

        if (url.pathname === "/sync") {
          syncCalls.push(url.href);
          return new Response("unexpected /sync", { status: 500 });
        }

        if (url.pathname === "/storage/presign") {
          const body = (await req.json()) as {
            username: string;
            method: "GET" | "PUT";
            key: string;
            expectedGeneration?: string;
          };
          presignCalls.push({ method: body.method, key: body.key });
          const headers: Record<string, string> = {};
          if (body.method === "PUT") {
            headers["content-type"] =
              body.key === "manifest.json"
                ? "application/json"
                : "application/gzip";
            headers["x-goog-if-generation-match"] =
              body.expectedGeneration ?? "0";
          }
          return Response.json({
            url: `https://gcs.example.test/${body.username}/${body.key}`,
            headers,
            expiresAt: Math.floor(Date.now() / 1000) + 900,
          });
        }

        if (url.origin === "https://gcs.example.test") {
          const key = url.pathname.slice(1);
          const existing = objects.get(key);

          if (req.method === "GET") {
            if (!existing) return new Response(null, { status: 404 });
            return new Response(new Uint8Array(existing.bytes), {
              status: 200,
              headers: {
                "x-goog-generation": String(existing.generation),
              },
            });
          }

          if (req.method === "PUT") {
            const match = req.headers.get("x-goog-if-generation-match");
            const currentGen = existing ? String(existing.generation) : "0";
            if (match !== currentGen) {
              return new Response(null, { status: 412 });
            }
            const generation = nextGen++;
            const bytes = new Uint8Array(await req.arrayBuffer());
            objects.set(key, { generation, bytes });
            return new Response(null, {
              status: 200,
              headers: { "x-goog-generation": String(generation) },
            });
          }
        }

        return new Response(null, { status: 404 });
      },
      { preconnect: fetch.preconnect },
    ),
  );

  return {
    objects,
    presignCalls,
    syncCalls,
    restore: () => fetchSpy.mockRestore(),
  };
}

async function createMemoryClient(
  sqlite: Awaited<ReturnType<typeof sqlite3InitModule>>,
) {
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
  await connected.promise;
  await client.sql(
    "CREATE TABLE pages (id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL DEFAULT '')",
  );
  await initializeSync(client, "pages");
  return client;
}

test("performs Litestream-style incremental sync, 412 retry, and compaction at 10", async () => {
  const sqlite = await sqlite3InitModule();
  const gcs = createFakeGcs();
  const clientA = await createMemoryClient(sqlite);
  const clientB = await createMemoryClient(sqlite);

  try {
    await clientA.sql`INSERT INTO pages VALUES ('p1', 'From A')`;
    await syncWithGcs(clientA, {
      baseUrl: "https://api.example.test",
      username: "kiran",
    });

    expect(gcs.syncCalls).toEqual([]);
    expect(gcs.objects.has(`kiran/${snapshotKey(0)}`)).toBe(true);
    expect(gcs.objects.has("kiran/manifest.json")).toBe(true);

    // Second replica pulls snapshot 0 and converges.
    await syncWithGcs(clientB, {
      baseUrl: "https://api.example.test",
      username: "kiran",
    });
    expect(await clientB.sql`SELECT title FROM pages WHERE id = 'p1'`).toEqual([
      { title: "From A" },
    ]);

    // Incremental delta on A: only delta 1 is uploaded.
    await clientA.sql`UPDATE pages SET title = 'Updated A' WHERE id = 'p1'`;
    await syncWithGcs(clientA, {
      baseUrl: "https://api.example.test",
      username: "kiran",
    });
    expect(gcs.objects.has(`kiran/${deltaKey(1)}`)).toBe(true);

    // Concurrent edit on B while B is behind: triggers pull + push on delta 2.
    await clientB.sql`INSERT INTO pages VALUES ('p2', 'From B')`;
    await syncWithGcs(clientB, {
      baseUrl: "https://api.example.test",
      username: "kiran",
    });
    expect(gcs.objects.has(`kiran/${deltaKey(2)}`)).toBe(true);
    expect(await clientB.sql`SELECT title FROM pages WHERE id = 'p1'`).toEqual([
      { title: "Updated A" },
    ]);

    // Push deltas up to SNAPSHOT_INTERVAL (10) to trigger compaction.
    for (let v = 3; v <= SNAPSHOT_INTERVAL; v++) {
      await clientA.sql`UPDATE pages SET title = ${`Title ${v}`} WHERE id = 'p1'`;
      await syncWithGcs(clientA, {
        baseUrl: "https://api.example.test",
        username: "kiran",
      });
    }

    expect(gcs.objects.has(`kiran/${snapshotKey(SNAPSHOT_INTERVAL)}`)).toBe(
      true,
    );
    const compactedManifest = JSON.parse(
      new TextDecoder().decode(gcs.objects.get("kiran/manifest.json")?.bytes),
    ) as { version: number; snapshot: { version: number }; deltas: unknown[] };
    expect(compactedManifest.version).toBe(SNAPSHOT_INTERVAL);
    expect(compactedManifest.snapshot.version).toBe(SNAPSHOT_INTERVAL);
    expect(compactedManifest.deltas).toEqual([]);

    // Fresh replica C restores directly from compacted snapshot 10.
    const clientC = await createMemoryClient(sqlite);
    try {
      await syncWithGcs(clientC, {
        baseUrl: "https://api.example.test",
        username: "kiran",
      });
      expect(
        await clientC.sql`SELECT id, title FROM pages ORDER BY id`,
      ).toEqual([
        { id: "p1", title: `Title ${SNAPSHOT_INTERVAL}` },
        { id: "p2", title: "From B" },
      ]);
    } finally {
      await clientC.destroy();
    }
  } finally {
    gcs.restore();
    await clientA.destroy();
    await clientB.destroy();
  }
});
