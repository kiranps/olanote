import type {
  SyncConflict,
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

  async load(): Promise<StorageState> {
    this.#client ??= this.createClient();
    const client = this.#client;
    try {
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
    this.#clearSaveTimer();
    this.#client?.dispose();
    this.#client = undefined;
    window.removeEventListener("beforeunload", this.#warnAboutUnsavedChanges);
  }

  async #runSync(action: "login" | "sync", credentials?: SyncCredentials) {
    this.#client ??= this.createClient();
    const client = this.#client;
    if (this.#refreshing) return;
    this.#refreshing = true;
    try {
      let finalStatus: SyncState | undefined;
      const result = await client.sync.run(
        action === "login" ? credentials : undefined,
        (update) => {
          finalStatus = update.status;
          this.#onSyncStatus(update);
        },
      );
      if (this.#disposed || this.#client !== client) return;
      this.#updateMetadata(result.sync);
      // A sync can update any model. Refresh this model only when the database
      // revision differs from the last model snapshot.
      if (result.sync.version !== this.#workspaceVersion) {
        const latest = await client.workspace.load();
        if (this.#disposed || this.#client !== client) return;
        this.#updateWorkspace(latest);
      }
      if (finalStatus) this.#sync = finalStatus;
    } catch (error) {
      if (this.#disposed || this.#client !== client) return;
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
      window.removeEventListener("beforeunload", this.#warnAboutUnsavedChanges);
      this.#emit();
    } else {
      this.#dispatch();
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
