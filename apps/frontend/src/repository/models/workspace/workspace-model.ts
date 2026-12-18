import { SyncEngine, type SyncCredentials } from "../../../lib/sqlite-sync";
import { SyncHttpTransport } from "../../exapi/sync-transport";
import type { DatabaseContext, DatabaseModel } from "../../db/model";
import { WorkspaceDb } from "./workspace-db";
import type { WorkspaceChange } from "./workspace-data";
import type { SyncStatus, WorkspaceResult } from "./workspace-api";

export function createWorkspaceModel({
  sqlite,
  db,
}: DatabaseContext): DatabaseModel {
  const workspace = new WorkspaceDb(sqlite, db);
  const sync = new SyncEngine(
    workspace.store,
    new SyncHttpTransport({
      onSession: (session) => workspace.store.bind(session.storageNamespace),
    }),
  );

  return {
    async handle(action, payload, notify) {
      switch (action) {
        case "load":
          return {
            workspace: workspace.read(),
            conflicts: workspace.conflicts,
            pending: workspace.pending,
          } satisfies WorkspaceResult;
        case "save":
          workspace.save(payload as WorkspaceChange);
          return {
            workspace: workspace.read(),
            conflicts: workspace.conflicts,
            pending: workspace.pending,
          } satisfies WorkspaceResult;
        case "login":
        case "sync": {
          let version = workspace.version;
          await sync.run(
            (status) => {
              const changed = workspace.version !== version;
              version = workspace.version;
              notify("sync-status", {
                status,
                workspace: changed ? workspace.read() : undefined,
                conflicts: workspace.conflicts,
                pending: workspace.pending,
              } satisfies SyncStatus);
            },
            action === "login" ? (payload as SyncCredentials) : undefined,
          );
          return undefined;
        }
        case "dismiss-conflict":
          workspace.dismiss(payload as number);
          return { conflicts: workspace.conflicts };
        default:
          throw new Error(`Unknown workspace action: ${action}`);
      }
    },
  };
}
