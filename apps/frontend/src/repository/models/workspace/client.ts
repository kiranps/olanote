import type { WorkspaceChange } from "../../../features/workspace/types";
import type { DatabaseWorkerClient } from "../../db/worker-client";

export class WorkspaceClient {
  constructor(private readonly worker: DatabaseWorkerClient) {}

  load() {
    return this.worker.request("workspace", "load", undefined);
  }

  save(change: WorkspaceChange) {
    return this.worker.request("workspace", "save", change);
  }
}

export function persistWorkspaceChange({
  client,
  change,
}: {
  client: Pick<WorkspaceClient, "save">;
  change: WorkspaceChange;
}) {
  return client.save(change);
}
