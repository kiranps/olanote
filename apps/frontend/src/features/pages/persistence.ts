import {
  type DatabaseConnection,
  clearOpfsStorage,
  openDatabase,
} from "../../data/db";
import type { GcsSyncOptions } from "../../lib/sqlite_sync";
import { appendChange } from "./change-queue";
import type { Page, PageChange } from "./types";

const documentSaveDelayMs = 350;

export type SaveState = "saved" | "saving" | "failed";

export type StorageState =
  | { state: "loading" }
  | { state: "unavailable" }
  | {
      state: "ready";
      pages: Page[];
      save: SaveState;
    };

export class PageStorage {
  #client?: DatabaseConnection;
  #pages?: Page[];
  #flushWaiters: { resolve: () => void; reject: (error: unknown) => void }[] =
    [];
  #queue: PageChange[] = [];
  #waiting = false;
  #failed = false;
  #disposed = false;
  #saveTimer?: number;
  #closing?: Promise<void>;

  constructor(
    private readonly onState: (state: StorageState) => void,
    private readonly persist: (
      client: DatabaseConnection["pages"],
      change: PageChange,
    ) => Promise<Page[]>,
    private readonly createClient: () => DatabaseConnection = openDatabase,
  ) {}

  save(change: PageChange) {
    appendChange(this.#queue, change, this.#waiting);
    window.addEventListener("beforeunload", this.#warnAboutUnsavedChanges);
    this.#clearSaveTimer();
    if (this.#failed) return;

    if (change.type === "edit" && this.#pages) {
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
      const result = await client.pages.list();
      if (this.#disposed || this.#client !== client) {
        throw new Error("Page storage was closed.");
      }
      this.#pages = result;
      return this.#snapshot();
    } catch (error) {
      if (this.#client === client) {
        this.#client = undefined;
        this.#closing = client.dispose().catch(() => {});
      }
      throw error;
    }
  }

  async sync(options: GcsSyncOptions): Promise<void> {
    await this.flush();
    const client = this.#client;
    if (!client || this.#disposed)
      throw new Error("Page storage is unavailable.");
    await client.sync(options);
    const pages = await client.pages.list();
    if (this.#disposed) throw new Error("Page storage was closed.");
    this.#pages = pages;
    this.#emit();
  }

  flush(): Promise<void> {
    if (this.#disposed)
      return Promise.reject(new Error("Page storage was closed."));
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

  async clear(): Promise<void> {
    const client = this.#client;
    const previousClosing = this.#closing;
    this.#client = undefined;
    this.dispose();
    await previousClosing;
    if (client) await client.clear();
    else await clearOpfsStorage();
  }

  dispose() {
    this.#disposed = true;
    this.#settleFlush(new Error("Page storage was closed."));
    this.#clearSaveTimer();
    const client = this.#client;
    this.#client = undefined;
    if (client) this.#closing = client.dispose().catch(() => {});
    window.removeEventListener("beforeunload", this.#warnAboutUnsavedChanges);
  }

  #onStored(result: Page[]) {
    this.#waiting = false;
    this.#pages = result;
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
    if (!this.#pages) {
      this.onState({ state: this.#failed ? "unavailable" : "loading" });
      return;
    }
    this.onState(this.#snapshot());
  }

  #snapshot(): StorageState {
    if (!this.#pages) return { state: "loading" };
    return {
      state: "ready",
      pages: this.#pages,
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
    if (!this.#pages || !request) return;
    this.#waiting = true;
    this.#emit();

    this.#client ??= this.createClient();
    const client = this.#client;
    void this.persist(client.pages, request)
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
    this.#failed = !this.#pages || this.#queue.length > 0;
    this.#client?.dispose();
    this.#client = undefined;
    this.#emit();
  }
}
