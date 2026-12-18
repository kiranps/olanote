import type { SyncConflict, SyncState } from "../../../lib/sqlite-sync";
import type { DatabaseWorkerClient } from "../../db/worker-client";
import type { WorkspaceChange, WorkspaceData } from "./workspace-data";

export type WorkspaceResult = {
  workspace: WorkspaceData;
  conflicts: SyncConflict[];
  pending: boolean;
};

export type SyncStatus = {
  status: SyncState;
  workspace?: WorkspaceData;
  conflicts: SyncConflict[];
  pending: boolean;
};

export function persistWorkspaceChange({
  client,
  change,
}: {
  client: DatabaseWorkerClient;
  change: WorkspaceChange;
}) {
  return client.request<WorkspaceResult>("workspace", "save", change);
}
