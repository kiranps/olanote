import type {
  SyncConflict,
  SyncCredentials,
  SyncState,
} from "../../../lib/sqlite-sync";
import { DatabaseWorkerClient } from "../../db/worker-client";
import type { SyncStatus, WorkspaceResult } from "./workspace-api";
import { appendChange } from "./change-queue";
import type { WorkspaceChange, WorkspaceData } from "./workspace-data";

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
  #client?: DatabaseWorkerClient;
  #workspace?: WorkspaceData;
  #revision = 0;
  #needsReconcile = false;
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
      client: DatabaseWorkerClient,
      change: WorkspaceChange,
    ) => Promise<WorkspaceResult>,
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
    this.#client ??= this.#openClient();
    try {
      const result = await this.#client.request<WorkspaceResult>(
        "workspace",
        "load",
      );
      this.#workspace = result.workspace;
      this.#conflicts = result.conflicts;
      this.#pending = result.pending;
      return this.#snapshot();
    } catch (error) {
      this.#client?.dispose();
      this.#client = undefined;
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
    this.#client ??= this.#openClient();
    return this.#client
      .request<{ conflicts: SyncConflict[] }>(
        "workspace",
        "dismiss-conflict",
        id,
      )
      .then(({ conflicts }) => {
        this.#conflicts = conflicts;
        this.#emit();
      })
      .catch((error) => {
        this.#fail(error);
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

  #openClient() {
    return new DatabaseWorkerClient();
  }

  #runSync(action: "login" | "sync", credentials?: SyncCredentials) {
    this.#client ??= this.#openClient();
    return this.#client
      .request<void>("workspace", action, credentials, (event, payload) => {
        if (event === "sync-status") {
          this.#onSyncStatus(payload as SyncStatus);
        }
      })
      .catch((error) => {
        this.#sync = {
          state: "failed",
          message: error instanceof Error ? error.message : "Sync failed.",
        };
        this.#fail(error);
        throw error;
      });
  }

  #onSyncStatus(data: SyncStatus) {
    this.#sync = data.status;
    if (data.workspace) {
      this.#workspace = data.workspace;
      this.#needsReconcile = true;
    }
    this.#conflicts = data.conflicts;
    this.#pending = data.pending;
    this.#emit();
  }

  #onStored(result: WorkspaceResult) {
    this.#waiting = false;
    this.#workspace = result.workspace;
    if (result.conflicts.length > this.#conflicts.length)
      this.#needsReconcile = true;
    this.#conflicts = result.conflicts;
    this.#pending = result.pending;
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
    if (!this.#queue.length && this.#needsReconcile) {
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

    this.#client ??= this.#openClient();
    void this.persist(this.#client, request)
      .then((result) => this.#onStored(result))
      .catch((error) => this.#fail(error));
  }

  #fail(error: unknown) {
    if (this.#disposed) return;
    this.#clearSaveTimer();
    console.error("OlaNote storage error", error);
    this.#waiting = false;
    this.#failed = !this.#workspace || this.#queue.length > 0;
    this.#client?.dispose();
    this.#client = undefined;
    this.#emit();
  }
}
