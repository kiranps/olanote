import {
  DatabaseClient,
  type DatabaseConnection,
} from "../../repository/db/client";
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
      save: SaveState;
    };

export class WorkspaceStorage {
  #client?: DatabaseConnection;
  #workspace?: WorkspaceData;
  #flushWaiters: { resolve: () => void; reject: (error: unknown) => void }[] =
    [];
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
    ) => Promise<WorkspaceData>,
    private readonly createClient: () => DatabaseConnection = () =>
      new DatabaseClient(),
  ) {}

  save(change: WorkspaceChange) {
    appendChange(this.#queue, change, this.#waiting);
    window.addEventListener("beforeunload", this.#warnAboutUnsavedChanges);
    this.#clearSaveTimer();
    if (this.#failed) return;

    if (change.type === "edit" && this.#workspace) {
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
      this.#workspace = result;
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

  retry() {
    this.#failed = false;
    this.#dispatch();
  }

  dispose() {
    this.#disposed = true;
    this.#settleFlush(new Error("Workspace storage was closed."));
    this.#clearSaveTimer();
    this.#client?.dispose();
    this.#client = undefined;
    window.removeEventListener("beforeunload", this.#warnAboutUnsavedChanges);
  }

  #onStored(result: WorkspaceData) {
    this.#waiting = false;
    this.#workspace = result;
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
    this.onState(this.#snapshot());
  }

  #snapshot(): StorageState {
    if (!this.#workspace) return { state: "loading" };
    return {
      state: "ready",
      workspace: this.#workspace,
      save: this.#queue.length ? (this.#failed ? "failed" : "saving") : "saved",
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
    this.#client?.dispose();
    this.#client = undefined;
    this.#emit();
  }
}
