import { crc32c, gzip } from "./archive";
import { SignedOutError, SyncRace } from "./errors";
import {
  checkpointInterval,
  manifestKey,
  parseManifest,
  snapshotKey,
  type Manifest,
  type VersionedKey,
} from "./manifest";
import type { SyncStore } from "./store";
import type { SyncTransport } from "./types";
import type {
  SyncAuthorization,
  SyncBatch,
  SyncCredentials,
  SyncState,
} from "./types";

export class SyncEngine {
  readonly #transport: SyncTransport;
  #running = false;

  constructor(
    readonly store: SyncStore,
    transport: SyncTransport,
  ) {
    this.#transport = transport;
  }

  authorize(session: SyncAuthorization) {
    if (!this.#transport.authorize) {
      throw new Error("The sync transport does not support authorization.");
    }
    this.#transport.authorize(session);
  }

  async #manifest() {
    const remote = await this.#transport.readManifest();
    if (!remote) return;
    if (crc32c(remote.bytes) !== remote.crc32c) throw new SyncRace();
    return {
      manifest: parseManifest(
        new TextDecoder().decode(remote.bytes),
        this.store.schemaVersion,
      ),
      generation: remote.generation,
    };
  }

  async #loadBatches(entries: VersionedKey[]) {
    const batches: SyncBatch[] = [];
    for (const entry of entries)
      batches.push({
        ...entry,
        bytes: await this.#transport.getObject(entry.key),
      });
    return batches;
  }

  async #initialize() {
    if (this.store.version !== 0)
      throw new Error("The linked remote manifest is missing.");
    const key = snapshotKey(0);
    await this.#storeSnapshot(0, await gzip(this.store.initialSnapshot()));
    const manifest: Manifest = {
      version: 0,
      schemaVersion: this.store.schemaVersion,
      snapshot: { version: 0, key },
      changesets: [],
    };
    await this.#transport.putObject(manifestKey, JSON.stringify(manifest), "0");
  }

  async #pull(manifest: Manifest) {
    const current = this.store.version;
    if (manifest.version < current) throw new SyncRace();
    if (manifest.version === current) return;
    const restore = manifest.snapshot.version > current;
    const start = restore ? manifest.snapshot.version : current;
    const batches = await this.#loadBatches(
      manifest.changesets.filter((batch) => batch.version > start),
    );
    const snapshot = restore
      ? this.store.openSnapshot(
          await this.#transport.getObject(manifest.snapshot.key),
          start,
        )
      : undefined;
    try {
      this.store.install(manifest.version, snapshot, batches);
    } finally {
      snapshot?.close();
    }
  }

  async #storeSnapshot(version: number, body: Blob, receipt?: VersionedKey) {
    const key = snapshotKey(version);
    if (await this.#transport.putObject(key, body)) return;
    const existing = this.store.openSnapshot(
      await this.#transport.getObject(key),
      version,
    );
    try {
      if (receipt && this.store.receiptKey(existing, version) !== receipt.key) {
        throw new Error(
          "A snapshot already exists for a different revision history.",
        );
      }
    } finally {
      existing.close();
    }
  }

  async #compact(manifest: Manifest, generation: string, version: number) {
    const batches = await this.#loadBatches(
      manifest.changesets.filter((batch) => batch.version <= version),
    );
    const checkpoint = this.store.openSnapshot(
      await this.#transport.getObject(manifest.snapshot.key),
      manifest.snapshot.version,
      true,
    );
    let snapshot: Uint8Array<ArrayBuffer>;
    try {
      snapshot = this.store.checkpoint(checkpoint, batches);
    } finally {
      checkpoint.close();
    }
    await this.#storeSnapshot(version, await gzip(snapshot), batches.at(-1));
    await this.#transport.putObject(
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
        const candidate = this.store.stage(generation, manifest.version + 1);
        if (!candidate) {
          const checkpoint =
            manifest.version - (manifest.version % checkpointInterval);
          if (checkpoint <= manifest.snapshot.version) return;
          await this.#compact(manifest, generation, checkpoint);
          continue;
        }
        if (
          !(await this.#transport.putObject(
            candidate.key,
            await gzip(candidate.bytes),
          ))
        ) {
          const existing = await this.#transport.getObject(candidate.key);
          if (
            existing.length !== candidate.bytes.length ||
            existing.some((byte, index) => byte !== candidate.bytes[index])
          ) {
            throw new Error(
              "A changeset already exists for a different upload.",
            );
          }
        }
        const published = await this.#transport.putObject(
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
        if (published) {
          this.store.acknowledge(candidate);
          const checkpoint =
            candidate.version - (candidate.version % checkpointInterval);
          if (!this.store.pending && checkpoint <= manifest.snapshot.version)
            return;
        }
      } catch (error) {
        if (!(error instanceof SyncRace)) throw error;
      }
    }
    throw new Error("The remote sync is still in progress. Retrying shortly.");
  }

  async run(report: (state: SyncState) => void, credentials?: SyncCredentials) {
    if (this.#running) return;
    this.#running = true;
    report({ state: "syncing" });
    try {
      if (credentials) await this.#transport.login(credentials);
      await this.#cycle();
      report({ state: "synced" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Sync failed.";
      if (
        error instanceof SignedOutError ||
        (credentials && !this.#transport.authenticated)
      )
        report({ state: "signed-out", message });
      else report({ state: "failed", message });
    } finally {
      this.#running = false;
    }
  }
}
