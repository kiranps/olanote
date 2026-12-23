import type { SQLocalDrizzle } from "sqlocal/drizzle";

export function getSyncEndpoint(): URL {
  return new URL(
    "/sync",
    import.meta.env.VITE_SYNC_SERVICE_BASE_URL || globalThis.location?.href,
  );
}

export function createRemoteSync(
  client: SQLocalDrizzle,
  ready: Promise<unknown>,
) {
  let syncing = Promise.resolve();
  let disposed = false;
  let disposal: Promise<void> | undefined;
  return {
    sync: (endpoint?: string) => {
      if (disposed) return Promise.reject(new Error("Database was closed."));
      const request = syncing
        .then(() => ready)
        .then(() => syncRemote(client, endpoint));
      syncing = request.catch(() => {});
      return request;
    },
    dispose: () => {
      if (disposal) return disposal;
      disposed = true;
      disposal = syncing
        .then(() => ready)
        .catch(() => {})
        .then(() => client.destroy());
      return disposal;
    },
  };
}

export async function syncRemote(
  client: SQLocalDrizzle,
  endpoint = getSyncEndpoint().href,
): Promise<void> {
  const url = new URL(endpoint, globalThis.location?.href);
  url.searchParams.delete("since");
  url.hash = "";
  const checkpointKey = url.href;

  async function exchange() {
    const { version, pulled, payload } = await client.transaction(
      async (tx) => {
        const [legacyCheckpoints] = await tx.sql`SELECT name FROM sqlite_schema
          WHERE type = 'table' AND name = '__sync_checkpoints'
            AND NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE name = 'custom_sync_checkpoints')`;
        if (legacyCheckpoints) {
          await tx.sql`ALTER TABLE __sync_checkpoints RENAME TO custom_sync_checkpoints`;
        }
        await tx.sql`CREATE TABLE IF NOT EXISTS custom_sync_checkpoints (
          endpoint TEXT PRIMARY KEY NOT NULL,
          push_version INTEGER NOT NULL DEFAULT 0,
          pull_version INTEGER NOT NULL DEFAULT 0
        )`;
        const [checkpoint] = await tx.sql<{
          push_version: number;
          pull_version: number;
        }>`SELECT push_version, pull_version FROM custom_sync_checkpoints WHERE endpoint = ${checkpointKey}`;
        const previousPush = checkpoint?.push_version ?? 0;
        const pulled = checkpoint?.pull_version ?? 0;
        const [current] = await tx.sql<{ version: number }>`
        SELECT COALESCE(MAX(db_version), 0) AS version FROM cloudsync_changes
      `;
        if (
          !current ||
          !Number.isSafeInteger(current.version) ||
          current.version < 0
        ) {
          throw new Error("Invalid local sync version.");
        }
        const { version } = current;
        // A no-op apply can advance the connection version without persisting a change.
        // Recover checkpoints from older clients by safely replaying local changes.
        const pushed = previousPush > version ? 0 : previousPush;
        const [result] = await tx.sql<{ payload: Uint8Array | null }>`
        SELECT cloudsync_payload_encode(
          tbl, pk, col_name, col_value,
          col_version, db_version, site_id, cl, seq
        ) AS payload
        FROM cloudsync_changes
        WHERE db_version > ${pushed}
          AND db_version <= ${version}
          AND site_id = cloudsync_siteid()
      `;
        return { version, pulled, payload: result?.payload ?? null };
      },
    );

    url.searchParams.set("since", String(pulled));
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: payload === null ? null : new Uint8Array(payload),
    });
    if (!response.ok) throw new Error(`Sync failed (HTTP ${response.status}).`);

    const header = response.headers.get("X-Sync-Version");
    const remoteVersion = Number(header);
    if (
      header === null ||
      !/^\d+$/.test(header) ||
      !Number.isSafeInteger(remoteVersion) ||
      remoteVersion < pulled
    ) {
      throw new Error("Invalid remote sync version.");
    }
    const incoming = new Uint8Array(await response.arrayBuffer());

    await client.transaction(async (tx) => {
      if (incoming.length > 0) {
        await tx.sql`PRAGMA defer_foreign_keys = ON`;
        await tx.sql`SELECT cloudsync_payload_apply(${incoming})`;
      }
      await tx.sql`
        INSERT INTO custom_sync_checkpoints (endpoint, push_version, pull_version)
        VALUES (${checkpointKey}, ${version}, ${remoteVersion})
        ON CONFLICT(endpoint) DO UPDATE SET
          push_version = excluded.push_version,
          pull_version = excluded.pull_version
      `;
    });
  }

  // A database can be open in multiple tabs, each with its own connection.
  if (globalThis.navigator?.locks) {
    await navigator.locks.request("sqlite-sync:remote-sync", exchange);
  } else {
    await exchange();
  }
}
