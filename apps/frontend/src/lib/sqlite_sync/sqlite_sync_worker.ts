import sqlite3InitModule from "@sqliteai/sqlite-wasm";
import {
  SQLocalProcessor,
  SQLiteOpfsDriver,
  type Sqlite3InitModule,
} from "sqlocal";

// SQLiteAI exposes the OO1 API used by SQLocal, but omits Worker1Promiser from its types.
const driver = new SQLiteOpfsDriver(
  sqlite3InitModule as unknown as Sqlite3InitModule,
);
const processor = new SQLocalProcessor(driver);
const worker = self as unknown as Pick<Worker, "onmessage" | "postMessage">;

worker.onmessage = (message) => {
  void processor.postMessage(message);
};
processor.onmessage = (message, transfer) => {
  worker.postMessage(message, transfer);
};
