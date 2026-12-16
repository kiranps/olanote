import { schemaVersion, type WorkspaceDb } from "./workspace-db";
import type { SyncState } from "./workspace-data";

type Session = {
  userId: string;
  workspaceId: string;
  accessToken: string;
  expiresAt: number;
};
type Ticket = {
  url: string;
  headers: Record<string, string>;
  generation?: string;
  crc32c?: string;
};
type VersionedKey = { version: number; key: string };
type Manifest = {
  version: number;
  schemaVersion: number;
  snapshot: VersionedKey;
  changesets: VersionedKey[];
};

const checkpointInterval = 100;
const manifestKey = "manifest.json";
const batchKey =
  /^changesets\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.bin\.gz$/;

class SyncRace extends Error {}
class SignedOut extends Error {}

function snapshotKey(version: number) {
  return `snapshots/${String(version).padStart(8, "0")}.sqlite.gz`;
}

function parseManifest(text: string): Manifest {
  const manifest = JSON.parse(text) as Manifest;
  if (
    manifest?.schemaVersion !== schemaVersion ||
    !Number.isSafeInteger(manifest.version) ||
    !Number.isSafeInteger(manifest.snapshot?.version) ||
    manifest.snapshot.version < 0 ||
    manifest.snapshot.version > manifest.version ||
    manifest.snapshot.version % checkpointInterval !== 0 ||
    manifest.snapshot.key !== snapshotKey(manifest.snapshot.version) ||
    !Array.isArray(manifest.changesets) ||
    manifest.changesets.length !== manifest.version - manifest.snapshot.version
  ) {
    throw new Error("The remote workspace manifest is incompatible.");
  }
  const keys = new Set<string>();
  for (const [index, batch] of manifest.changesets.entries()) {
    if (
      batch?.version !== manifest.snapshot.version + index + 1 ||
      !batchKey.test(batch.key) ||
      keys.has(batch.key)
    ) {
      throw new Error("The remote workspace has an invalid changeset history.");
    }
    keys.add(batch.key);
  }
  return manifest;
}

function crc32c(bytes: Uint8Array) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0x82f63b78 : 0);
  }
  crc = ~crc;
  return btoa(
    String.fromCharCode(
      crc >>> 24,
      (crc >>> 16) & 255,
      (crc >>> 8) & 255,
      crc & 255,
    ),
  );
}

async function gzip(bytes: Uint8Array<ArrayBuffer>) {
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).blob();
}

async function gunzip(response: Response) {
  if (!response.body) throw new Error("Storage response was empty.");
  const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export class WorkspaceSync {
  #session?: Session;
  #signedOut = false;
  #retryDelay = 1000;
  #retryAt = 0;
  #running = false;

  constructor(readonly workspace: WorkspaceDb) {}

  async #authenticate(
    path: "/auth/login" | "/auth/refresh",
    credentials?: { username: string; password: string },
  ) {
    const response = await fetch(path, {
      method: "POST",
      headers: credentials ? { "Content-Type": "application/json" } : undefined,
      body: credentials ? JSON.stringify(credentials) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 401) {
      this.#session = undefined;
      this.#signedOut = true;
      throw new SignedOut(
        credentials ? "Username or password is incorrect." : undefined,
      );
    }
    if (!response.ok) {
      throw new Error(
        response.status === 429
          ? "Too many login attempts. Try again in a minute."
          : "The credential broker is unavailable.",
      );
    }
    const session = (await response.json()) as Session;
    this.workspace.bind(`${session.userId}/${session.workspaceId}`);
    this.#signedOut = false;
    this.#session = session;
  }

  async #ticket(
    method: "GET" | "PUT",
    key: string,
    expectedGeneration?: string,
  ) {
    if (!this.#session || this.#session.expiresAt <= Date.now() / 1000 + 15) {
      await this.#authenticate("/auth/refresh");
    }
    const request = () =>
      fetch("/storage/presign", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.#session?.accessToken}`,
        },
        body: JSON.stringify({ method, key, expectedGeneration }),
        signal: AbortSignal.timeout(15_000),
      });
    let response = await request();
    if (response.status === 401) {
      await this.#authenticate("/auth/refresh");
      response = await request();
    }
    if (response.status === 401) {
      this.#session = undefined;
      this.#signedOut = true;
      throw new SignedOut();
    }
    if (method === "GET" && key === manifestKey && response.status === 404)
      return;
    if (!response.ok) throw new Error("Could not obtain a storage URL.");
    return (await response.json()) as Ticket;
  }

  #fetch(ticket: Ticket, method: "GET" | "PUT", body?: BodyInit) {
    return fetch(ticket.url, {
      method,
      headers: ticket.headers,
      body,
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
  }

  async #manifest() {
    const ticket = await this.#ticket("GET", manifestKey);
    if (!ticket) return;
    const response = await this.#fetch(ticket, "GET");
    if (response.status === 404 || response.status === 412)
      throw new SyncRace();
    if (!response.ok)
      throw new Error("Could not download the workspace manifest.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!ticket.generation || !ticket.crc32c)
      throw new Error(
        "Storage did not return the manifest generation and checksum.",
      );
    if (crc32c(bytes) !== ticket.crc32c) throw new SyncRace();
    return {
      manifest: parseManifest(new TextDecoder().decode(bytes)),
      generation: ticket.generation,
    };
  }

  async #get(key: string) {
    const ticket = await this.#ticket("GET", key);
    if (!ticket) throw new Error("Missing storage URL.");
    const response = await this.#fetch(ticket, "GET");
    if (!response.ok)
      throw new Error(
        `Could not download ${key.startsWith("snapshots/") ? "a workspace snapshot" : "a published changeset"}.`,
      );
    return gunzip(response);
  }

  async #put(key: string, bytes: BodyInit, generation?: string) {
    const ticket = await this.#ticket("PUT", key, generation);
    if (!ticket) throw new Error("Missing storage URL.");
    const response = await this.#fetch(ticket, "PUT", bytes);
    if (response.status === 412) return false;
    if (!response.ok) throw new Error("Could not upload to workspace storage.");
    return true;
  }

  async #loadBatches(entries: VersionedKey[]) {
    const batches = [];
    for (const entry of entries)
      batches.push({ ...entry, bytes: await this.#get(entry.key) });
    return batches;
  }

  async #initialize() {
    if (this.workspace.version !== 0)
      throw new Error("The linked workspace manifest is missing.");
    const key = snapshotKey(0);
    await this.#storeSnapshot(0, await gzip(this.workspace.initialSnapshot()));
    const manifest: Manifest = {
      version: 0,
      schemaVersion,
      snapshot: { version: 0, key },
      changesets: [],
    };
    await this.#put(manifestKey, JSON.stringify(manifest), "0");
  }

  async #pull(manifest: Manifest) {
    const current = this.workspace.version;
    if (manifest.version < current) throw new SyncRace();
    if (manifest.version === current) return;
    const restore = manifest.snapshot.version > current;
    const start = restore ? manifest.snapshot.version : current;
    const batches = await this.#loadBatches(
      manifest.changesets.filter((batch) => batch.version > start),
    );
    const snapshot = restore
      ? this.workspace.openSnapshot(
          await this.#get(manifest.snapshot.key),
          start,
        )
      : undefined;
    try {
      this.workspace.install(manifest.version, snapshot, batches);
    } finally {
      snapshot?.db.close();
    }
  }

  async #storeSnapshot(version: number, body: Blob, receipt?: VersionedKey) {
    const key = snapshotKey(version);
    if (await this.#put(key, body)) return;
    const existing = this.workspace.openSnapshot(await this.#get(key), version);
    try {
      if (
        receipt &&
        existing.db.selectValue("SELECT key FROM receipts WHERE version = ?", [
          version,
        ]) !== receipt.key
      ) {
        throw new Error(
          "A snapshot already exists for a different revision history.",
        );
      }
    } finally {
      existing.db.close();
    }
  }

  async #compact(manifest: Manifest, generation: string, version: number) {
    const batches = await this.#loadBatches(
      manifest.changesets.filter((batch) => batch.version <= version),
    );
    const checkpoint = this.workspace.openSnapshot(
      await this.#get(manifest.snapshot.key),
      manifest.snapshot.version,
      true,
    );
    let snapshot: Uint8Array<ArrayBuffer>;
    try {
      snapshot = this.workspace.checkpoint(checkpoint, batches);
    } finally {
      checkpoint.db.close();
    }
    await this.#storeSnapshot(version, await gzip(snapshot), batches.at(-1));
    await this.#put(
      manifestKey,
      JSON.stringify({
        ...manifest,
        snapshot: { version, key: snapshotKey(version) },
        changesets: manifest.changesets.filter(
          (batch) => batch.version > version,
        ),
      }),
      generation,
    );
  }

  async #cycle() {
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const remote = await this.#manifest();
        if (!remote) {
          await this.#initialize();
          continue;
        }
        const { manifest, generation } = remote;
        await this.#pull(manifest);
        const candidate = this.workspace.stage(
          generation,
          manifest.version + 1,
        );
        if (!candidate) {
          const checkpoint =
            manifest.version - (manifest.version % checkpointInterval);
          if (checkpoint <= manifest.snapshot.version) return;
          await this.#compact(manifest, generation, checkpoint);
          continue;
        }
        if (!(await this.#put(candidate.key, await gzip(candidate.bytes)))) {
          const existing = await this.#get(candidate.key);
          if (
            existing.length !== candidate.bytes.length ||
            existing.some((byte, index) => byte !== candidate.bytes[index])
          ) {
            throw new Error(
              "A changeset already exists for a different upload.",
            );
          }
        }
        await this.#put(
          manifestKey,
          JSON.stringify({
            ...manifest,
            version: candidate.version,
            changesets: [
              ...manifest.changesets,
              { version: candidate.version, key: candidate.key },
            ],
          }),
          generation,
        );
      } catch (error) {
        if (!(error instanceof SyncRace)) throw error;
      }
    }
    throw new Error("The workspace is still syncing. Retrying shortly.");
  }

  async run(
    report: (state: SyncState) => void,
    credentials?: { username: string; password: string },
    force = false,
  ) {
    if (this.#running) return;
    if (
      !credentials &&
      (this.#signedOut || (!force && Date.now() < this.#retryAt))
    )
      return;
    this.#running = true;
    report({ state: "syncing" });
    try {
      if (credentials) await this.#authenticate("/auth/login", credentials);
      await this.#cycle();
      this.#retryAt = 0;
      this.#retryDelay = 1000;
      report({ state: "synced" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Sync failed.";
      if (error instanceof SignedOut || (credentials && !this.#session))
        report({ state: "signed-out", message });
      else {
        this.#retryAt = Date.now() + this.#retryDelay;
        this.#retryDelay = Math.min(60_000, this.#retryDelay * 2);
        report({ state: "failed", message, retryAt: this.#retryAt });
      }
    } finally {
      this.#running = false;
    }
  }
}
