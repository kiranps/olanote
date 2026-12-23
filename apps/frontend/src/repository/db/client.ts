import type { SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy";
import { drizzle, SQLocalDrizzle } from "sqlocal/drizzle";
import {
  SyncConflictError,
  type SyncAuthorization,
  type SyncCredentials,
  type SyncMetadata,
  type SyncUpdate,
} from "../../lib/sqlite-sync";
import { WorkspaceClient } from "../models/workspace/client";
import { WorkspaceModel } from "../models/workspace/model";
import { databaseConfig } from "./config";
import {
  syncErrorType,
  syncMessageType,
  syncResultType,
  syncUpdateType,
  type DatabaseResult,
  type SyncRequest,
  type SyncResponse,
} from "./worker-protocol";

type Pending = {
  resolve: (value: SyncMetadata) => void;
  reject: (error: Error) => void;
  onUpdate?: (update: SyncUpdate) => void;
};

export class SyncClient {
  #nextId = 0;
  #tail: Promise<void> = Promise.resolve();
  readonly #pending = new Map<number, Pending>();

  constructor(private readonly worker: Worker) {
    worker.addEventListener("message", this.#onMessage);
    worker.addEventListener("error", this.#onError);
    worker.addEventListener("messageerror", this.#onMessageError);
  }

  #onMessage = (event: MessageEvent<unknown>) => {
    const message = event.data as SyncResponse | undefined;
    if (!message || typeof message !== "object") return;
    if (message.type === syncUpdateType) {
      this.#pending.get(message.requestId)?.onUpdate?.(message.update);
      return;
    }
    if (message.type === syncResultType) {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      pending.resolve(message.sync);
      return;
    }
    if (message.type === syncErrorType) {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      pending.reject(new Error(message.message));
    }
  };

  #onError = (event: ErrorEvent) => {
    this.#rejectAll(
      new Error(event.message || "The database worker failed to start."),
    );
  };

  #onMessageError = () => {
    this.#rejectAll(
      new Error("The database worker returned an unreadable message."),
    );
  };

  #rejectAll(error: Error) {
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
  }

  #request(
    action: string,
    payload?: unknown,
    onUpdate?: (update: SyncUpdate) => void,
  ) {
    const id = ++this.#nextId;
    return new Promise<SyncMetadata>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, onUpdate });
      try {
        this.worker.postMessage({
          type: syncMessageType,
          id,
          action,
          payload,
        } satisfies SyncRequest);
      } catch (error) {
        this.#pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  #exclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(task, task);
    this.#tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #result(
    action: string,
    payload?: unknown,
  ): Promise<DatabaseResult<void>> {
    const sync = await this.#request(action, payload);
    return { data: undefined, sync };
  }

  ready() {
    return this.#request("ready");
  }

  metadata() {
    return this.#request("metadata");
  }

  status() {
    return this.#result("status");
  }

  bind(namespace: string) {
    return this.#result("bind", namespace);
  }

  authorize(session: SyncAuthorization) {
    return this.#result("authorize", session);
  }

  dismiss(id: number) {
    return this.#result("dismiss", id);
  }

  run(
    credentials: SyncCredentials | undefined,
    notify: (update: SyncUpdate) => void,
  ): Promise<DatabaseResult<void>> {
    return this.#exclusive(async () => {
      const sync = await this.#request("run", credentials, notify);
      return { data: undefined, sync };
    });
  }

  read<T>(operation: () => Promise<T>) {
    return this.#exclusive(operation);
  }

  write<T>(
    operation: () => Promise<T>,
    describeConflict: (error: SyncConflictError) => string = (error) =>
      error.message,
  ): Promise<T | undefined> {
    return this.#exclusive(async () => {
      await this.#request("write:begin");
      try {
        const result = await operation();
        await this.#request("write:commit");
        return result;
      } catch (error) {
        if (error instanceof SyncConflictError) {
          await this.#request("write:abort", describeConflict(error));
          return undefined;
        }
        await this.#request("write:abort");
        throw error;
      }
    });
  }

  dispose() {
    this.worker.removeEventListener("message", this.#onMessage);
    this.worker.removeEventListener("error", this.#onError);
    this.worker.removeEventListener("messageerror", this.#onMessageError);
    this.#rejectAll(new Error("The database worker was stopped."));
  }
}

export type DatabaseConnection = {
  workspace: Pick<WorkspaceClient, "load" | "save">;
  sync: Pick<SyncClient, "status" | "bind" | "authorize" | "run" | "dismiss">;
  dispose(): void;
};

export class DatabaseClient implements DatabaseConnection {
  readonly #worker: Worker;
  readonly #sqlocal: SQLocalDrizzle;
  readonly workspace: WorkspaceClient;
  readonly sync: SyncClient;

  constructor() {
    this.#worker = new Worker(new URL("./worker.ts", import.meta.url), {
      type: "module",
    });
    this.#sqlocal = new SQLocalDrizzle({
      databasePath: databaseConfig.path,
      processor: this.#worker,
    });
    this.sync = new SyncClient(this.#worker);
    const orm = drizzle(this.#sqlocal.driver) as SqliteRemoteDatabase;
    const model = new WorkspaceModel({
      orm,
      write: this.sync.write.bind(this.sync),
    });
    this.workspace = new WorkspaceClient(model, this.sync);
  }

  dispose() {
    this.sync.dispose();
    void this.#sqlocal.destroy(true).catch(() => {});
  }
}
