import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { WorkspaceDb } from "./workspace-db";
import type { WorkspaceRequest, WorkspaceResponse } from "./workspace-data";
import { WorkspaceSync } from "./workspace-sync";

async function openWorkspace() {
  const sqlite = await sqlite3InitModule();
  if (!sqlite.oo1.OpfsDb) {
    throw new Error(
      "OPFS storage is unavailable. This app requires cross-origin isolation and a browser with OPFS support.",
    );
  }
  const db = new sqlite.oo1.OpfsDb("/workspace.sqlite3");
  try {
    const workspace = new WorkspaceDb(sqlite, db);
    return { workspace, sync: new WorkspaceSync(workspace) };
  } catch (error) {
    db.close();
    throw error;
  }
}

let database: ReturnType<typeof openWorkspace> | undefined;

function respond(response: WorkspaceResponse) {
  globalThis.postMessage(response);
}

globalThis.addEventListener(
  "message",
  async ({ data }: MessageEvent<WorkspaceRequest>) => {
    try {
      database ??= openWorkspace();
      const { workspace, sync } = await database;
      switch (data.type) {
        case "load":
          respond({
            type: "loaded",
            workspace: workspace.read(),
            conflicts: workspace.conflicts,
          });
          break;
        case "login":
        case "sync": {
          let version = workspace.version;
          await sync.run(
            (status) => {
              const changed = workspace.version !== version;
              version = workspace.version;
              respond({
                type: "sync-status",
                status,
                workspace: changed ? workspace.read() : undefined,
                conflicts: workspace.conflicts,
                pending: workspace.pending,
              });
            },
            data.type === "login" ? data.credentials : undefined,
            data.type === "sync" && data.force,
          );
          break;
        }
        case "dismiss-conflict":
          workspace.dismiss(data.id);
          respond({ type: "conflicts", conflicts: workspace.conflicts });
          break;
        default:
          workspace.save(data);
          respond({
            type: "saved",
            workspace: workspace.read(),
            conflicts: workspace.conflicts,
          });
      }
    } catch (error) {
      respond({
        type: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  },
);
