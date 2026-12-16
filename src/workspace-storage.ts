import type {
  WorkspaceChange,
  WorkspaceData,
  WorkspaceRequest,
  WorkspaceResponse,
} from "./workspace-data";

const documentSaveDelayMs = 350;

export type StorageState =
  | { state: "loading" }
  | { state: "unavailable" }
  | {
      state: "ready";
      workspace: WorkspaceData;
      save: "saved" | "saving" | "failed";
    };

export class WorkspaceStorage {
  #worker?: Worker;
  #workspace?: WorkspaceData;
  #queue: WorkspaceChange[] = [];
  #waiting = false;
  #failed = false;
  #saveTimer?: number;

  constructor(private readonly onState: (state: StorageState) => void) {}

  save(change: WorkspaceChange) {
    const last = this.#queue.at(-1);
    // Replace an unsent snapshot only when no other mutation separates the edits.
    if (
      this.#queue.length > (this.#waiting ? 1 : 0) &&
      last?.type === "edit" &&
      change.type === "edit" &&
      last.id === change.id
    ) {
      this.#queue[this.#queue.length - 1] = change;
    } else {
      this.#queue.push(change);
    }
    window.addEventListener("beforeunload", this.#warnAboutUnsavedChanges);
    this.#clearSaveTimer();
    if (this.#failed) return;

    if (change.type === "edit" && this.#workspace) {
      this.onState({
        state: "ready",
        workspace: this.#workspace,
        save: "saving",
      });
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

  dispose() {
    this.#clearSaveTimer();
    this.#worker?.terminate();
    window.removeEventListener("beforeunload", this.#warnAboutUnsavedChanges);
  }

  #clearSaveTimer() {
    window.clearTimeout(this.#saveTimer);
    this.#saveTimer = undefined;
  }

  #warnAboutUnsavedChanges(event: BeforeUnloadEvent) {
    event.preventDefault();
    event.returnValue = true;
  }

  #dispatch() {
    if (this.#failed || this.#waiting || this.#saveTimer !== undefined) return;
    const request: WorkspaceRequest | undefined = this.#workspace
      ? this.#queue[0]
      : { type: "load" };
    if (!request) return;
    this.#waiting = true;
    this.onState(
      this.#workspace
        ? { state: "ready", workspace: this.#workspace, save: "saving" }
        : { state: "loading" },
    );

    try {
      this.#worker ??= this.#openWorker();
      this.#worker.postMessage(request);
    } catch (error) {
      this.#fail(error);
    }
  }

  #openWorker() {
    const url = new URL("./storage/workspace.worker.js", document.baseURI);
    // Select the SAH pool even when the host enables cross-origin isolation.
    url.searchParams.set("opfs-disable", "1");
    url.searchParams.set("opfs-wl-disable", "1");
    const worker = new Worker(url, { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<WorkspaceResponse>) => {
      this.#waiting = false;
      if (data.type === "error") {
        this.#fail(data.message);
        return;
      }

      if (data.type === "loaded") this.#workspace = data.workspace;
      else this.#queue.shift();

      if (this.#queue.length === 0) {
        window.removeEventListener(
          "beforeunload",
          this.#warnAboutUnsavedChanges,
        );
        this.onState({
          state: "ready",
          workspace: this.#workspace!,
          save: "saved",
        });
      } else {
        this.#dispatch();
      }
    };
    worker.onerror = (event) => this.#fail(event.message);
    worker.onmessageerror = () =>
      this.#fail("The storage worker returned an unreadable message.");
    return worker;
  }

  #fail(error: unknown) {
    this.#clearSaveTimer();
    console.error("OlaNote storage error", error);
    this.#waiting = false;
    this.#failed = !this.#workspace || this.#queue.length > 0;
    this.#worker?.terminate();
    this.#worker = undefined;
    this.onState(
      this.#workspace
        ? {
            state: "ready",
            workspace: this.#workspace,
            save: this.#queue.length > 0 ? "failed" : "saved",
          }
        : { state: "unavailable" },
    );
  }
}
