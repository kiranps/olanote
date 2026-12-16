import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import {
  initialPages,
  type WorkspaceData,
  type WorkspaceRequest,
  type WorkspaceResponse,
} from "./workspace-data";

async function openDatabase() {
  const sqlite = await sqlite3InitModule();
  const pool = await sqlite.installOpfsSAHPoolVfs({
    directory: ".olanote-sqlite",
    preserveOnInitFailure: true,
  });
  const db = new pool.OpfsSAHPoolDb("/workspace.sqlite3");
  try {
    db.exec("PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL;");
    const version = db.selectValue("PRAGMA user_version");
    if (version === 0) {
      db.transaction((db) => {
        db.exec(`
          CREATE TABLE pages (
            position INTEGER PRIMARY KEY,
            id TEXT NOT NULL UNIQUE,
            parent_id TEXT REFERENCES pages(id),
            title TEXT NOT NULL,
            document TEXT NOT NULL DEFAULT '[]'
              CHECK (json_valid(document) AND json_type(document) = 'array')
          ) STRICT;
          PRAGMA user_version = 1;
        `);
        for (const page of initialPages) {
          db.exec({
            sql: "INSERT INTO pages (id, parent_id, title, document) VALUES (?, ?, ?, ?)",
            bind: [
              page.id,
              page.parentId,
              page.title,
              JSON.stringify(page.document),
            ],
          });
        }
      });
    } else if (version !== 1) {
      throw new Error(`Unsupported workspace schema version: ${version}`);
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

let database: ReturnType<typeof openDatabase> | undefined;

function respond(response: WorkspaceResponse) {
  globalThis.postMessage(response);
}

globalThis.addEventListener(
  "message",
  async ({ data }: MessageEvent<WorkspaceRequest>) => {
    try {
      database ??= openDatabase();
      const db = await database;
      switch (data.type) {
        case "load": {
          const workspace: WorkspaceData = { pages: [], documents: {} };
          const rows = db.selectObjects(
            "SELECT id, parent_id, title, document FROM pages ORDER BY position",
          );
          for (const row of rows) {
            const id = row.id as string;
            workspace.pages.push({
              id,
              parentId: row.parent_id as string | null,
              title: row.title as string,
            });
            const document = JSON.parse(
              row.document as string,
            ) as WorkspaceData["documents"][string];
            if (document.length > 0) workspace.documents[id] = document;
          }
          if (workspace.pages.length === 0)
            throw new Error("The workspace contains no pages.");
          respond({ type: "loaded", workspace });
          return;
        }
        case "create":
          db.exec({
            sql: "INSERT INTO pages (id, parent_id, title) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING",
            bind: [data.page.id, data.page.parentId, data.page.title],
          });
          break;
        case "rename":
          db.exec({
            sql: "UPDATE pages SET title = ? WHERE id = ?",
            bind: [data.title, data.id],
          });
          if (db.changes() !== 1) throw new Error("The page no longer exists.");
          break;
        case "edit":
          db.exec({
            sql: "UPDATE pages SET document = ? WHERE id = ?",
            bind: [JSON.stringify(data.document), data.id],
          });
          if (db.changes() !== 1) throw new Error("The page no longer exists.");
          break;
      }
      respond({ type: "saved" });
    } catch (error) {
      respond({
        type: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  },
);
