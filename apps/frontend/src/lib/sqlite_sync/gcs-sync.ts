import type { SQLocalDrizzle } from "sqlocal/drizzle";

export const SNAPSHOT_INTERVAL = 10;
export const MAX_SYNC_RETRIES = 6;

const MANIFEST_KEY = "manifest.json";
const SNAPSHOT_KEY_RE = /^snapshots\/\d{16}\.bin\.gz$/;
const DELTA_KEY_RE = /^deltas\/\d{16}-\d{16}\.bin\.gz$/;

export type VersionedKey = {
  version: number;
  key: string;
};

export type Manifest = {
  version: number;
  snapshot: VersionedKey;
  deltas: VersionedKey[];
};

export type GcsSyncOptions = {
  baseUrl?: string;
  username: string;
};

type PresignTicket = {
  url: string;
  headers: Record<string, string>;
  expiresAt: number;
};

export function getBackendBaseUrl(): string {
  return (
    import.meta.env.VITE_SYNC_SERVICE_BASE_URL ||
    globalThis.location?.origin ||
    ""
  );
}

export function snapshotKey(version: number): string {
  return `snapshots/${String(version).padStart(16, "0")}.bin.gz`;
}

export function deltaKey(version: number): string {
  const padded = String(version).padStart(16, "0");
  return `deltas/${padded}-${padded}.bin.gz`;
}

export function parseManifest(text: string): Manifest {
  const manifest = JSON.parse(text) as Manifest;
  if (
    !manifest ||
    !Number.isSafeInteger(manifest.version) ||
    manifest.version < 0 ||
    !manifest.snapshot ||
    !Number.isSafeInteger(manifest.snapshot.version) ||
    manifest.snapshot.version < 0 ||
    manifest.snapshot.version > manifest.version ||
    !SNAPSHOT_KEY_RE.test(manifest.snapshot.key) ||
    manifest.snapshot.key !== snapshotKey(manifest.snapshot.version) ||
    !Array.isArray(manifest.deltas) ||
    manifest.deltas.length !== manifest.version - manifest.snapshot.version
  ) {
    throw new Error("Remote manifest is incompatible.");
  }
  for (const [index, delta] of manifest.deltas.entries()) {
    if (
      !delta ||
      delta.version !== manifest.snapshot.version + index + 1 ||
      !DELTA_KEY_RE.test(delta.key)
    ) {
      throw new Error("Remote manifest delta history is invalid.");
    }
  }
  return manifest;
}

export async function gzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === "function") {
    const stream = new Blob([new Uint8Array(bytes)])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const { gzipSync } = await import("node:zlib");
  return new Uint8Array(gzipSync(bytes));
}

export async function gunzipResponse(response: Response): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array();
  if (typeof DecompressionStream === "function") {
    const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const { gunzipSync } = await import("node:zlib");
  return new Uint8Array(gunzipSync(new Uint8Array(await response.arrayBuffer())));
}

async function presign(
  baseUrl: string,
  username: string,
  method: "GET" | "PUT",
  key: string,
  expectedGeneration?: string,
): Promise<PresignTicket> {
  const url = new URL("/storage/presign", baseUrl || globalThis.location?.href);
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username,
      method,
      key,
      ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
    }),
  });
  if (!response.ok) {
    throw new Error(`Presign failed (HTTP ${response.status}).`);
  }
  return (await response.json()) as PresignTicket;
}

async function readManifest(
  baseUrl: string,
  username: string,
): Promise<{ manifest: Manifest; generation: string } | undefined> {
  const ticket = await presign(baseUrl, username, "GET", MANIFEST_KEY);
  const response = await fetch(ticket.url, {
    method: "GET",
    headers: ticket.headers,
    cache: "no-store",
  });
  if (response.status === 404) return undefined;
  if (!response.ok) {
    throw new Error(`Could not read manifest (HTTP ${response.status}).`);
  }
  const generation = response.headers.get("x-goog-generation");
  if (!generation || !/^[1-9]\d*$/.test(generation)) {
    throw new Error(
      "Storage did not expose x-goog-generation. Check bucket CORS configuration.",
    );
  }
  const manifest = parseManifest(await response.text());
  return { manifest, generation };
}

async function getPayload(
  baseUrl: string,
  username: string,
  key: string,
): Promise<Uint8Array> {
  const ticket = await presign(baseUrl, username, "GET", key);
  const response = await fetch(ticket.url, {
    method: "GET",
    headers: ticket.headers,
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`Could not download ${key} (HTTP ${response.status}).`);
  }
  return gunzipResponse(response);
}

async function putSegment(
  baseUrl: string,
  username: string,
  key: string,
  rawPayload: Uint8Array,
): Promise<void> {
  const compressed = await gzipBytes(rawPayload);
  const ticket = await presign(baseUrl, username, "PUT", key);
  const response = await fetch(ticket.url, {
    method: "PUT",
    headers: ticket.headers,
    body: new Uint8Array(compressed),
  });
  if (response.status === 412) {
    // Immutable segment already exists; safe to proceed.
    return;
  }
  if (!response.ok) {
    throw new Error(`Could not upload ${key} (HTTP ${response.status}).`);
  }
}

async function putManifest(
  baseUrl: string,
  username: string,
  manifest: Manifest,
  expectedGeneration: string,
): Promise<string | undefined> {
  const ticket = await presign(
    baseUrl,
    username,
    "PUT",
    MANIFEST_KEY,
    expectedGeneration,
  );
  const response = await fetch(ticket.url, {
    method: "PUT",
    headers: ticket.headers,
    body: JSON.stringify(manifest),
  });
  if (response.status === 412) return undefined;
  if (!response.ok) {
    throw new Error(`Could not update manifest (HTTP ${response.status}).`);
  }
  return response.headers.get("x-goog-generation") ?? "";
}

async function ensureCheckpointsTable(client: SQLocalDrizzle, endpoint: string) {
  return client.transaction(async (tx) => {
    await tx.sql`CREATE TABLE IF NOT EXISTS custom_sync_checkpoints (
      endpoint TEXT PRIMARY KEY NOT NULL,
      push_version INTEGER NOT NULL DEFAULT 0,
      pull_version INTEGER NOT NULL DEFAULT 0
    )`;
    const [row] = await tx.sql<{
      push_version: number;
      pull_version: number;
    }>`SELECT push_version, pull_version FROM custom_sync_checkpoints WHERE endpoint = ${endpoint}`;
    return {
      pushVersion: row?.push_version ?? 0,
      pullVersion: row?.pull_version ?? -1,
    };
  });
}

async function saveCheckpoints(
  client: SQLocalDrizzle,
  endpoint: string,
  pushVersion: number,
  pullVersion: number,
) {
  await client.transaction(async (tx) => {
    await tx.sql`
      INSERT INTO custom_sync_checkpoints (endpoint, push_version, pull_version)
      VALUES (${endpoint}, ${pushVersion}, ${pullVersion})
      ON CONFLICT(endpoint) DO UPDATE SET
        push_version = excluded.push_version,
        pull_version = excluded.pull_version
    `;
  });
}

async function encodeAllChanges(client: SQLocalDrizzle): Promise<{
  version: number;
  payload: Uint8Array;
}> {
  return client.transaction(async (tx) => {
    const [cur] = await tx.sql<{ version: number }>`
      SELECT COALESCE(MAX(db_version), 0) AS version FROM cloudsync_changes
    `;
    const version = cur?.version ?? 0;
    const [row] = await tx.sql<{ payload: Uint8Array | null }>`
      SELECT cloudsync_payload_encode(
        tbl, pk, col_name, col_value,
        col_version, db_version, site_id, cl, seq
      ) AS payload
      FROM cloudsync_changes
    `;
    return { version, payload: row?.payload ?? new Uint8Array() };
  });
}

async function encodeLocalDelta(
  client: SQLocalDrizzle,
  previousPush: number,
): Promise<{ version: number; payload: Uint8Array | null }> {
  return client.transaction(async (tx) => {
    const [cur] = await tx.sql<{ version: number }>`
      SELECT COALESCE(MAX(db_version), 0) AS version FROM cloudsync_changes
    `;
    const version = cur?.version ?? 0;
    const pushed = previousPush > version ? 0 : previousPush;
    const [row] = await tx.sql<{ payload: Uint8Array | null }>`
      SELECT cloudsync_payload_encode(
        tbl, pk, col_name, col_value,
        col_version, db_version, site_id, cl, seq
      ) AS payload
      FROM cloudsync_changes
      WHERE db_version > ${pushed}
        AND db_version <= ${version}
        AND site_id = cloudsync_siteid()
    `;
    return { version, payload: row?.payload ?? null };
  });
}

export async function syncWithGcs(
  client: SQLocalDrizzle,
  options: GcsSyncOptions,
): Promise<void> {
  const baseUrl = options.baseUrl ?? getBackendBaseUrl();
  const { username } = options;
  const checkpointKey = `gcs:${username}`;

  async function exchange() {
    for (let attempt = 0; attempt < MAX_SYNC_RETRIES; attempt++) {
      const checkpoint = await ensureCheckpointsTable(client, checkpointKey);
      const remote = await readManifest(baseUrl, username);

      if (!remote) {
        const { version, payload } = await encodeAllChanges(client);
        const snapKey = snapshotKey(0);
        await putSegment(baseUrl, username, snapKey, payload);
        const initialManifest: Manifest = {
          version: 0,
          snapshot: { version: 0, key: snapKey },
          deltas: [],
        };
        const createdGen = await putManifest(
          baseUrl,
          username,
          initialManifest,
          "0",
        );
        if (createdGen === undefined) continue;
        await saveCheckpoints(client, checkpointKey, version, 0);
        return;
      }

      const { manifest, generation } = remote;
      let { pushVersion, pullVersion } = checkpoint;

      // 1. Pull only what we haven't seen yet.
      if (pullVersion < manifest.version) {
        const keysToFetch: string[] = [];
        if (pullVersion < manifest.snapshot.version) {
          keysToFetch.push(manifest.snapshot.key);
          for (const delta of manifest.deltas) {
            keysToFetch.push(delta.key);
          }
        } else {
          for (const delta of manifest.deltas) {
            if (delta.version > pullVersion) {
              keysToFetch.push(delta.key);
            }
          }
        }
        const payloads = await Promise.all(
          keysToFetch.map((key) => getPayload(baseUrl, username, key)),
        );
        await client.transaction(async (tx) => {
          await tx.sql`PRAGMA defer_foreign_keys = ON`;
          for (const payload of payloads) {
            if (payload.length > 0) {
              await tx.sql`SELECT cloudsync_payload_apply(${payload})`;
            }
          }
        });
        pullVersion = manifest.version;
        await saveCheckpoints(client, checkpointKey, pushVersion, pullVersion);
      }

      // 2. Push local incremental changes if any.
      const { version: localVersion, payload: localDelta } =
        await encodeLocalDelta(client, pushVersion);

      if (!localDelta || localDelta.length === 0) {
        await saveCheckpoints(client, checkpointKey, localVersion, pullVersion);
        return;
      }

      const nextVersion = manifest.version + 1;
      const nextDeltaKey = deltaKey(nextVersion);
      await putSegment(baseUrl, username, nextDeltaKey, localDelta);

      const nextManifest: Manifest = {
        version: nextVersion,
        snapshot: manifest.snapshot,
        deltas: [
          ...manifest.deltas,
          { version: nextVersion, key: nextDeltaKey },
        ],
      };
      const updatedGen = await putManifest(
        baseUrl,
        username,
        nextManifest,
        generation,
      );
      if (updatedGen === undefined) {
        // 412 Precondition Failed: another writer updated manifest.json first.
        continue;
      }

      pushVersion = localVersion;
      pullVersion = nextVersion;
      await saveCheckpoints(client, checkpointKey, pushVersion, pullVersion);

      // 3. Compact into a snapshot every SNAPSHOT_INTERVAL (10) deltas.
      if (nextManifest.version - nextManifest.snapshot.version >= SNAPSHOT_INTERVAL) {
        const { payload: fullSnapshot } = await encodeAllChanges(client);
        const compactKey = snapshotKey(nextVersion);
        await putSegment(baseUrl, username, compactKey, fullSnapshot);
        const genForCompact =
          updatedGen || (await readManifest(baseUrl, username))?.generation;
        if (genForCompact) {
          await putManifest(
            baseUrl,
            username,
            {
              version: nextVersion,
              snapshot: { version: nextVersion, key: compactKey },
              deltas: [],
            },
            genForCompact,
          );
        }
      }
      return;
    }
    throw new Error("Remote sync conflicted too many times. Please try again.");
  }

  if (globalThis.navigator?.locks) {
    await navigator.locks.request("sqlite-sync:remote-sync", exchange);
  } else {
    await exchange();
  }
}

export function createRemoteSync(
  client: SQLocalDrizzle,
  ready: Promise<unknown>,
) {
  let syncing = Promise.resolve();
  let disposed = false;
  let disposal: Promise<void> | undefined;
  return {
    sync: (options: GcsSyncOptions) => {
      if (disposed) return Promise.reject(new Error("Database was closed."));
      const request = syncing
        .then(() => ready)
        .then(() => syncWithGcs(client, options));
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
