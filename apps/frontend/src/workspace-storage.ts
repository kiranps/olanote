import type {
  SyncConflict,
  SyncState,
  WorkspaceChange,
  WorkspaceData,
  WorkspaceRequest,
  WorkspaceResponse,
} from "./workspace-data";

const documentSaveDelayMs = 350;
const syncIntervalMs = 30_000;

export type StorageState =
  | { state: "loading" }
  | { state: "unavailable" }
  | {
      state: "ready";
      workspace: WorkspaceData;
      revision: number;
      save: "saved" | "saving" | "failed";
      sync: SyncState;
      conflicts: SyncConflict[];
    };

export class WorkspaceStorage {
  #worker?: Worker;
  #workspace?: WorkspaceData;
  #revision = 0;
  #needsReconcile = false;
  #conflicts: SyncConflict[] = [];
  #sync: SyncState = { state: "checking" };
  #queue: WorkspaceChange[] = [];
  #waiting = false;
  #failed = false;
  #saveTimer?: number;
  #syncRetry?: number;
  #syncInterval: number;

  constructor(private readonly onState: (state: StorageState) => void) {
    this.#syncInterval = window.setInterval(this.#scheduleSync, syncIntervalMs);
    window.addEventListener("online", this.#scheduleSync);
    window.addEventListener("focus", this.#scheduleSync);
  }

  save(change: WorkspaceChange) {
    const last = this.#queue.at(-1);
    // Keep the base of the first edit when replacing an unsent document.
    if (
      this.#queue.length > (this.#waiting ? 1 : 0) &&
      last?.type === "edit" &&
      change.type === "edit" &&
      last.id === change.id
    ) {
      this.#queue[this.#queue.length - 1] = {
        ...change,
        previous: last.previous,
      };
    } else {
      this.#queue.push(change);
    }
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

  retry() {
    this.#failed = false;
    this.#dispatch();
  }

  login(credentials: { username: string; password: string }) {
    this.#post({ type: "login", credentials });
  }

  retrySync() {
    this.#post({ type: "sync", force: true });
  }

  dismissConflict(id: number) {
    this.#post({ type: "dismiss-conflict", id });
  }

  dispose() {
    this.#clearSaveTimer();
    window.clearInterval(this.#syncInterval);
    window.clearTimeout(this.#syncRetry);
    this.#worker?.terminate();
    this.#worker = undefined;
    window.removeEventListener("online", this.#scheduleSync);
    window.removeEventListener("focus", this.#scheduleSync);
    window.removeEventListener("beforeunload", this.#warnAboutUnsavedChanges);
  }

  #scheduleSync = () => {
    if (
      this.#queue.length ||
      this.#waiting ||
      this.#sync.state === "signed-out"
    )
      return;
    this.#post({ type: "sync" });
  };

  #post(request: WorkspaceRequest) {
    this.#worker?.postMessage(request);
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
    if (!this.#workspace) {
      this.onState({ state: this.#failed ? "unavailable" : "loading" });
      return;
    }
    if (!this.#queue.length && this.#needsReconcile) {
      this.#revision++;
      this.#needsReconcile = false;
    }
    this.onState({
      state: "ready",
      workspace: this.#workspace,
      revision: this.#revision,
      save: this.#queue.length ? (this.#failed ? "failed" : "saving") : "saved",
      sync: this.#sync,
      conflicts: this.#conflicts,
    });
  }

  #dispatch() {
    if (this.#failed || this.#waiting || this.#saveTimer !== undefined) return;
    const request: WorkspaceRequest | undefined = this.#workspace
      ? this.#queue[0]
      : { type: "load" };
    if (!request) return;
    this.#waiting = true;
    this.#emit();

    try {
      this.#worker ??= this.#openWorker();
      this.#worker.postMessage(request);
    } catch (error) {
      this.#fail(error);
    }
  }

  #openWorker() {
    const worker = new Worker(
      new URL("/storage/workspace.worker.js", location.origin),
      {
        type: "module",
      },
    );
    worker.onmessage = ({ data }: MessageEvent<WorkspaceResponse>) => {
      switch (data.type) {
        case "error":
          this.#fail(data.message);
          return;
        case "sync-status": {
          this.#sync = data.status;
          window.clearTimeout(this.#syncRetry);
          if (data.status.state === "failed") {
            this.#syncRetry = window.setTimeout(
              this.#scheduleSync,
              Math.max(0, data.status.retryAt - Date.now()),
            );
          } else if (data.status.state === "synced" && data.pending) {
            this.#syncRetry = window.setTimeout(this.#scheduleSync, 0);
          }
          if (data.workspace) {
            this.#workspace = data.workspace;
            this.#needsReconcile = true;
          }
          this.#conflicts = data.conflicts;
          this.#emit();
          return;
        }
        case "conflicts":
          this.#conflicts = data.conflicts;
          this.#emit();
          return;
        case "loaded":
        case "saved": {
          this.#waiting = false;
          this.#workspace = data.workspace;
          if (data.conflicts.length > this.#conflicts.length)
            this.#needsReconcile = true;
          this.#conflicts = data.conflicts;
          if (data.type === "saved") this.#queue.shift();
          if (this.#queue.length === 0) {
            window.removeEventListener(
              "beforeunload",
              this.#warnAboutUnsavedChanges,
            );
            this.#emit();
            this.#scheduleSync();
          } else {
            this.#dispatch();
          }
        }
      }
    };
    worker.onerror = (event) =>
      this.#fail(event.message || "The workspace worker failed to start.");
    worker.onmessageerror = () =>
      this.#fail("The workspace worker returned an unreadable message.");
    return worker;
  }

  #fail(error: unknown) {
    this.#clearSaveTimer();
    console.error("OlaNote storage error", error);
    this.#waiting = false;
    this.#failed = !this.#workspace || this.#queue.length > 0;
    this.#worker?.terminate();
    this.#worker = undefined;
    this.#emit();
  }
}
