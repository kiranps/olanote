import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { SQLocalProcessor } from "sqlocal";
import {
  SqliteSyncPlugin,
  type SyncAuthorization,
  type SyncCredentials,
} from "../../lib/sqlite-sync";
import { syncOptions } from "./config";
import { OlaNoteDriver } from "./driver";
import { migrateDatabase } from "./migrations";
import {
  syncErrorType,
  syncMessageType,
  syncResultType,
  syncUpdateType,
  type SyncRequest,
  type SyncResponse,
} from "./worker-protocol";

let plugin: SqliteSyncPlugin | undefined;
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
driver.onReady = (sqlite, db) => {
  try {
    db.exec(
      "PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL; PRAGMA trusted_schema = OFF",
    );
    const sync = new SqliteSyncPlugin(sqlite, db, syncOptions);
    migrateDatabase(sqlite, db, sync.store);
    plugin = sync;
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

function post(message: SyncResponse) {
  scope.postMessage(message);
}

async function handleSync(request: SyncRequest) {
  try {
    await ready;
    if (initError !== undefined) throw initError;
    if (!plugin) throw new Error("Workspace storage is unavailable.");
    const sync = plugin;
    switch (request.action) {
      case "ready":
      case "metadata":
      case "status":
        break;
      case "bind":
        sync.bind(request.payload as string);
        break;
      case "authorize":
        sync.authorize(request.payload as SyncAuthorization);
        break;
      case "dismiss":
        sync.dismiss(request.payload as number);
        break;
      case "run":
        await sync.run(
          (update) =>
            post({
              type: syncUpdateType,
              requestId: request.id,
              update,
            }),
          request.payload as SyncCredentials | undefined,
        );
        break;
      case "write:begin":
        sync.beginWrite();
        break;
      case "write:commit":
        sync.commitWrite();
        break;
      case "write:abort":
        sync.abortWrite(request.payload as string | undefined);
        break;
      default:
        throw new Error(`Unknown sync action: ${request.action}`);
    }
    post({
      type: syncResultType,
      id: request.id,
      sync: sync.metadata(),
    });
  } catch (error) {
    post({
      type: syncErrorType,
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
    message.type === syncMessageType
  ) {
    void handleSync(message as SyncRequest);
    return;
  }
  void processor.postMessage(event);
};

processor.onmessage = (message, transfer) => {
  scope.postMessage(message, transfer);
};
