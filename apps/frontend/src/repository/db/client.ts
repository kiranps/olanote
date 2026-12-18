import type {
  SyncAuthorization,
  SyncCredentials,
  SyncUpdate,
} from "../../lib/sqlite-sync";
import { WorkspaceClient } from "../models/workspace/client";
import { DatabaseWorkerClient } from "./worker-client";

export class SyncClient {
  constructor(private readonly worker: DatabaseWorkerClient) {}

  bind(namespace: string) {
    return this.worker.request("sync", "bind", namespace);
  }

  authorize(session: SyncAuthorization) {
    return this.worker.request("sync", "authorize", session);
  }

  status() {
    return this.worker.request("sync", "status", undefined);
  }

  run(
    credentials: SyncCredentials | undefined,
    notify: (event: SyncUpdate) => void,
  ) {
    return this.worker.request("sync", "run", credentials, notify);
  }

  dismiss(id: number) {
    return this.worker.request("sync", "dismiss", id);
  }
}

export type DatabaseConnection = {
  workspace: Pick<WorkspaceClient, "load" | "save">;
  sync: Pick<SyncClient, "status" | "bind" | "authorize" | "run" | "dismiss">;
  dispose(): void;
};

export class DatabaseClient implements DatabaseConnection {
  readonly #worker = new DatabaseWorkerClient();
  readonly workspace = new WorkspaceClient(this.#worker);
  readonly sync = new SyncClient(this.#worker);

  dispose() {
    this.#worker.dispose();
  }
}
