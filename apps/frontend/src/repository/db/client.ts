import type { SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy";
import { drizzle, SQLocalDrizzle } from "sqlocal/drizzle";
import { WorkspaceClient } from "../models/workspace/client";
import { WorkspaceModel } from "../models/workspace/model";
import { databaseConfig } from "./config";
import {
  databaseErrorType,
  databaseMessageType,
  databaseResultType,
  type DatabaseAction,
  type DatabaseRequest,
  type DatabaseResponse,
} from "./worker-protocol";

type Pending = {
  resolve: () => void;
  reject: (error: Error) => void;
};

export class DatabaseSession {
  #nextId = 0;
  #tail: Promise<void> = Promise.resolve();
  readonly #pending = new Map<number, Pending>();

  constructor(private readonly worker: Worker) {
    worker.addEventListener("message", this.#onMessage);
    worker.addEventListener("error", this.#onError);
    worker.addEventListener("messageerror", this.#onMessageError);
  }

  #onMessage = (event: MessageEvent<unknown>) => {
    const message = event.data as DatabaseResponse | undefined;
    if (!message || typeof message !== "object") return;
    if (message.type === databaseResultType) {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      pending.resolve();
      return;
    }
    if (message.type === databaseErrorType) {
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

  #request(action: DatabaseAction) {
    const id = ++this.#nextId;
    return new Promise<void>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      try {
        this.worker.postMessage({
          type: databaseMessageType,
          id,
          action,
        } satisfies DatabaseRequest);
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

  ready() {
    return this.#request("ready");
  }

  read<T>(operation: () => Promise<T>) {
    return this.#exclusive(operation);
  }

  write<T>(operation: () => Promise<T>): Promise<T> {
    return this.#exclusive(async () => {
      await this.#request("write:begin");
      try {
        const result = await operation();
        await this.#request("write:commit");
        return result;
      } catch (error) {
        await this.#request("write:abort").catch(() => {});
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
  dispose(): void;
};

export class DatabaseClient implements DatabaseConnection {
  readonly #worker: Worker;
  readonly #sqlocal: SQLocalDrizzle;
  readonly #database: DatabaseSession;
  readonly workspace: WorkspaceClient;

  constructor() {
    this.#worker = new Worker(new URL("./worker.ts", import.meta.url), {
      type: "module",
    });
    this.#sqlocal = new SQLocalDrizzle({
      databasePath: databaseConfig.path,
      processor: this.#worker,
    });
    this.#database = new DatabaseSession(this.#worker);
    const orm = drizzle(this.#sqlocal.driver) as SqliteRemoteDatabase;
    const model = new WorkspaceModel({
      orm,
      write: this.#database.write.bind(this.#database),
    });
    this.workspace = new WorkspaceClient(model, this.#database);
  }

  dispose() {
    this.#database.dispose();
    void this.#sqlocal.destroy(true).catch(() => {});
  }
}
