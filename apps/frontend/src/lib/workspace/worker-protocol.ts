import type { SyncConflict, SyncState } from "../sync";
import type { WorkspaceChange, WorkspaceData } from "./workspace-data";

export type WorkspaceRequest =
  | { type: "load" }
  | { type: "login"; credentials: { username: string; password: string } }
  | { type: "sync" }
  | { type: "dismiss-conflict"; id: number }
  | WorkspaceChange;

export type WorkspaceResponse =
  | {
      type: "loaded" | "saved";
      workspace: WorkspaceData;
      conflicts: SyncConflict[];
    }
  | {
      type: "sync-status";
      status: SyncState;
      workspace?: WorkspaceData;
      conflicts: SyncConflict[];
    }
  | { type: "conflicts"; conflicts: SyncConflict[] }
  | { type: "error"; message: string };
