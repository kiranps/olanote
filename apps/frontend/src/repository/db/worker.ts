import type { Database } from "@sqlite.org/sqlite-wasm";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { SQLocalProcessor } from "sqlocal";
import { OlaNoteDriver } from "./driver";
import { migrateDatabase } from "./migrations";
import {
  databaseErrorType,
  databaseMessageType,
  databaseResultType,
  type DatabaseRequest,
  type DatabaseResponse,
} from "./worker-protocol";

let database: Database | undefined;
let initError: unknown;
let resolveReady!: () => void;
const ready = new Promise<void>((resolve) => {
  resolveReady = resolve;
});

const driver = new OlaNoteDriver(
  sqlite3InitModule as unknown as ConstructorParameters<
    typeof OlaNoteDriver
  >[0],
);
driver.onInitError = (error) => {
  initError = error;
  resolveReady();
};
driver.onReady = (_sqlite, db) => {
  try {
    db.exec(
      "PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL; PRAGMA trusted_schema = OFF",
    );
    migrateDatabase(db);
    database = db;
  } catch (error) {
    initError = error;
  } finally {
    resolveReady();
  }
};

const processor = new SQLocalProcessor(driver);
const scope = self as unknown as {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

function post(message: DatabaseResponse) {
  scope.postMessage(message);
}

async function handleDatabase(request: DatabaseRequest) {
  try {
    await ready;
    if (initError !== undefined) throw initError;
    if (!database) throw new Error("Workspace storage is unavailable.");
    switch (request.action) {
      case "ready":
        break;
      case "write:begin":
        database.exec("BEGIN");
        break;
      case "write:commit":
        database.exec("COMMIT");
        break;
      case "write:abort":
        database.exec("ROLLBACK");
        break;
      default:
        throw new Error(`Unknown database action: ${request.action}`);
    }
    post({ type: databaseResultType, id: request.id });
  } catch (error) {
    post({
      type: databaseErrorType,
      id: request.id,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

scope.onmessage = (event: MessageEvent) => {
  const message = event.data as { type?: unknown } | undefined;
  if (
    message &&
    typeof message === "object" &&
    message.type === databaseMessageType
  ) {
    void handleDatabase(message as DatabaseRequest);
    return;
  }
  void processor.postMessage(event);
};

processor.onmessage = (message, transfer) => {
  scope.postMessage(message, transfer);
};
