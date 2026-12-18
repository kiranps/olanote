import type { Database } from "@sqlite.org/sqlite-wasm";
import type { SyncConflictError } from "../../lib/sqlite-sync";
import type { SQLiteWasmDatabase } from "./drizzle";

export type DatabaseContext = {
  db: Database;
  orm: SQLiteWasmDatabase;
  write(
    operation: () => void,
    describeConflict?: (error: SyncConflictError) => string,
  ): void;
};

export type ModelMigration = {
  version: number;
  apply(db: Database, previousVersion: number): void;
};

export type ModelSchema = {
  seed(db: Database): void;
  validate(db: Database): void;
  migrations: readonly ModelMigration[];
  copy(from: Database, to: Database): void;
};

export type Operation<Payload, Result, Event = never> = {
  payload: Payload;
  result: Result;
  event: Event;
};

export type ModelHandlers<
  Contract extends Record<string, Operation<unknown, unknown, unknown>>,
> = {
  [Action in keyof Contract]: (
    payload: Contract[Action]["payload"],
    notify: (event: Contract[Action]["event"]) => void,
  ) => Contract[Action]["result"] | Promise<Contract[Action]["result"]>;
};
