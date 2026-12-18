import type {
  SyncConflict,
  SyncAuthorization,
  SyncCredentials,
  SyncState,
  SyncMetadata,
  SyncUpdate,
} from "../../lib/sqlite-sync";
import {
  DatabaseClient,
  type DatabaseConnection,
} from "../../repository/db/client";
import type { DatabaseResult } from "../../repository/db/worker-protocol";
import type { WorkspaceClient } from "../../repository/models/workspace/client";
import { appendChange } from "./change-queue";
import type { WorkspaceChange, WorkspaceData } from "./types";

const documentSaveDelayMs = 350;

export type SaveState = "saved" | "saving" | "failed";

export type StorageState =
  | { state: "loading" }
  | { state: "unavailable" }
  | {
      state: "ready";
      workspace: WorkspaceData;
      revision: number;
      save: SaveState;
      sync: SyncState;
      conflicts: SyncConflict[];
      pending: boolean;
    };

export class WorkspaceStorage {
  #client?: DatabaseConnection;
  #workspace?: WorkspaceData;
  #revision = 0;
  #workspaceVersion?: number;
  #needsReconcile = false;
  #refreshing = false;
  #syncTask?: Promise<SyncState>;
  #flushWaiters: { resolve: () => void; reject: (error: unknown) => void }[] =
    [];
  #conflicts: SyncConflict[] = [];
  #pending = false;
  #sync: SyncState = { state: "idle" };
  #queue: WorkspaceChange[] = [];
  #waiting = false;
  #failed = false;
  #disposed = false;
  #saveTimer?: number;

  constructor(
    private readonly onState: (state: StorageState) => void,
    private readonly persist: (
      client: Pick<WorkspaceClient, "save">,
      change: WorkspaceChange,
    ) => Promise<DatabaseResult<WorkspaceData>>,
    private readonly createClient: () => DatabaseConnection = () =>
      new DatabaseClient(),
  ) {}

  save(change: WorkspaceChange) {
    appendChange(this.#queue, change, this.#waiting);
    window.addEventListener("beforeunload", this.#warnAboutUnsavedChanges);
    this.#clearSaveTimer();
    if (this.#failed) return;

    if (
      change.type === "edit" &&
      this.#workspace &&
      this.#sync.state !== "syncing"
    ) {
      this.#emit();
      this.#saveTimer = window.setTimeout(() => {
        this.#saveTimer = undefined;
        this.#dispatch();
      }, documentSaveDelayMs);
      return;
    }
    this.#dispatch();
  }

  async load(
    namespace?: string,
    authorization?: SyncAuthorization,
  ): Promise<StorageState> {
    this.#client ??= this.createClient();
    const client = this.#client;
    try {
      if (namespace) await client.sync.bind(namespace);
      if (authorization) {
        if (authorization.storageNamespace !== namespace) {
          throw new Error("The login session does not match this workspace.");
        }
        await client.sync.authorize(authorization);
      }
      const result = await client.workspace.load();
      if (this.#disposed || this.#client !== client) {
        throw new Error("Workspace storage was closed.");
      }
      this.#updateWorkspace(result);
      this.#needsReconcile = false;
      return this.#snapshot();
    } catch (error) {
      if (this.#client === client) {
        client.dispose();
        this.#client = undefined;
      }
      throw error;
    }
  }

  flush(): Promise<void> {
    if (this.#disposed)
      return Promise.reject(new Error("Workspace storage was closed."));
    if (this.#queue.length === 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.#flushWaiters.push({ resolve, reject });
      this.#clearSaveTimer();
      this.#failed = false;
      this.#dispatch();
    });
  }

  async syncBeforeLogout(): Promise<void> {
    // Finish any sync already running before taking the final remote snapshot.
    await this.#syncTask?.catch(() => {});
    const status = await this.retrySync();
    if (status.state !== "synced" || this.#pending) {
      const message =
        status.state === "failed" || status.state === "signed-out"
          ? status.message
          : undefined;
      throw new Error(message || "Some changes could not be synced.");
    }
  }

  retry() {
    this.#failed = false;
    this.#dispatch();
  }

  login(credentials: SyncCredentials) {
    return this.#runSync("login", credentials);
  }

  retrySync() {
    return this.#runSync("sync");
  }

  dismissConflict(id: number) {
    this.#client ??= this.createClient();
    const client = this.#client;
    return client.sync
      .dismiss(id)
      .then(({ sync }) => {
        if (this.#disposed || this.#client !== client) return;
        this.#updateMetadata(sync);
        this.#emit();
      })
      .catch((error) => {
        if (!this.#disposed && this.#client === client) this.#fail(error);
        throw error;
      });
  }

  dispose() {
    this.#disposed = true;
    this.#settleFlush(new Error("Workspace storage was closed."));
    this.#clearSaveTimer();
    this.#client?.dispose();
    this.#client = undefined;
    window.removeEventListener("beforeunload", this.#warnAboutUnsavedChanges);
  }

  #runSync(
    action: "login" | "sync",
    credentials?: SyncCredentials,
  ): Promise<SyncState> {
    if (!this.#syncTask) {
      this.#syncTask = this.#performSync(action, credentials).finally(() => {
        this.#syncTask = undefined;
      });
    }
    return this.#syncTask;
  }

  async #performSync(
    action: "login" | "sync",
    credentials?: SyncCredentials,
  ): Promise<SyncState> {
    this.#client ??= this.createClient();
    const client = this.#client;
    this.#refreshing = true;
    this.#sync = { state: "syncing" };
    this.#emit();
    try {
      let finalStatus: SyncState | undefined;
      const result = await client.sync.run(
        action === "login" ? credentials : undefined,
        (update) => {
          finalStatus = update.status;
          this.#onSyncStatus(update);
        },
      );
      if (this.#disposed || this.#client !== client)
        throw new Error("Workspace storage was closed.");
      this.#updateMetadata(result.sync);
      // A sync can update any model. Refresh this model only when the database
      // revision differs from the last model snapshot.
      if (result.sync.version !== this.#workspaceVersion) {
        const latest = await client.workspace.load();
        if (this.#disposed || this.#client !== client)
          throw new Error("Workspace storage was closed.");
        this.#updateWorkspace(latest);
      }
      if (finalStatus) this.#sync = finalStatus;
      return this.#sync;
    } catch (error) {
      if (this.#disposed || this.#client !== client) throw error;
      this.#sync = {
        state: "failed",
        message: error instanceof Error ? error.message : "Sync failed.",
      };
      this.#fail(error);
      throw error;
    } finally {
      this.#refreshing = false;
      this.#emit();
    }
  }

  #updateMetadata(metadata: SyncMetadata) {
    this.#conflicts = metadata.conflicts;
    this.#pending = metadata.pending;
  }

  #onSyncStatus(update: SyncUpdate) {
    if (update.status.state === "syncing") this.#sync = update.status;
    this.#updateMetadata(update);
    this.#emit();
  }

  #updateWorkspace(result: DatabaseResult<WorkspaceData>) {
    if (
      this.#workspaceVersion !== undefined &&
      (result.sync.version !== this.#workspaceVersion ||
        result.sync.conflicts.length > this.#conflicts.length)
    ) {
      this.#needsReconcile = true;
    }
    this.#workspaceVersion = result.sync.version;
    this.#workspace = result.data;
    this.#updateMetadata(result.sync);
  }

  #onStored(result: DatabaseResult<WorkspaceData>) {
    this.#waiting = false;
    this.#updateWorkspace(result);
    this.#queue.shift();
    if (this.#queue.length === 0) {
      this.#settleFlush();
      window.removeEventListener("beforeunload", this.#warnAboutUnsavedChanges);
      this.#emit();
    } else {
      this.#dispatch();
    }
  }

  #settleFlush(error?: unknown) {
    for (const waiter of this.#flushWaiters.splice(0)) {
      if (error !== undefined) waiter.reject(error);
      else waiter.resolve();
    }
  }

  #clearSaveTimer() {
    window.clearTimeout(this.#saveTimer);
    this.#saveTimer = undefined;
  }

  #warnAboutUnsavedChanges(event: BeforeUnloadEvent) {
    event.preventDefault();
    event.returnValue = true;
  }

  #emit() {
    if (this.#disposed) return;
    if (!this.#workspace) {
      this.onState({ state: this.#failed ? "unavailable" : "loading" });
      return;
    }
    if (!this.#queue.length && this.#needsReconcile && !this.#refreshing) {
      this.#revision++;
      this.#needsReconcile = false;
    }
    this.onState(this.#snapshot());
  }

  #snapshot(): StorageState {
    if (!this.#workspace) return { state: "loading" };
    return {
      state: "ready",
      workspace: this.#workspace,
      revision: this.#revision,
      save: this.#queue.length ? (this.#failed ? "failed" : "saving") : "saved",
      sync: this.#sync,
      conflicts: this.#conflicts,
      pending: this.#pending,
    };
  }

  #dispatch() {
    if (
      this.#disposed ||
      this.#failed ||
      this.#waiting ||
      this.#saveTimer !== undefined
    )
      return;
    const request = this.#queue[0];
    if (!this.#workspace || !request) return;
    this.#waiting = true;
    this.#emit();

    this.#client ??= this.createClient();
    const client = this.#client;
    void this.persist(client.workspace, request)
      .then((result) => {
        if (this.#client === client && !this.#disposed) this.#onStored(result);
      })
      .catch((error) => {
        if (this.#client === client && !this.#disposed) this.#fail(error);
      });
  }

  #fail(error: unknown) {
    if (this.#disposed) return;
    this.#clearSaveTimer();
    console.error("OlaNote storage error", error);
    this.#settleFlush(error);
    this.#waiting = false;
    this.#failed = !this.#workspace || this.#queue.length > 0;
    if (this.#sync.state === "syncing") {
      this.#sync = {
        state: "failed",
        message: error instanceof Error ? error.message : "Sync failed.",
      };
    }
    this.#client?.dispose();
    this.#client = undefined;
    this.#emit();
  }
}
