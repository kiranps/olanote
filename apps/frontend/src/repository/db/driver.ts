import type { Database, Sqlite3Static } from "@sqlite.org/sqlite-wasm";
import { SQLiteMemoryDriver, SQLiteOpfsDriver } from "sqlocal";

type DriverInit = NonNullable<
  ConstructorParameters<typeof SQLiteOpfsDriver>[0]
>;
type DriverConfig = Parameters<SQLiteOpfsDriver["init"]>[0];

type RawAccess = {
  sqlite?: Sqlite3Static;
  db?: Database;
};

function rawAccess(driver: SQLiteMemoryDriver): RawAccess {
  const internal = driver as unknown as {
    sqlite3?: Sqlite3Static;
    db?: Database;
  };
  return { sqlite: internal.sqlite3, db: internal.db };
}

export class OlaNoteDriver extends SQLiteOpfsDriver {
  onReady?: (sqlite: Sqlite3Static, db: Database) => void;
  onInitError?: (error: unknown) => void;

  constructor(init?: DriverInit) {
    super(init);
  }

  override async init(config: DriverConfig) {
    try {
      await super.init(config);
    } catch (error) {
      this.onInitError?.(error);
      return;
    }
    const { sqlite, db } = rawAccess(this);
    if (sqlite && db) this.onReady?.(sqlite, db);
  }

  get rawSqlite() {
    return rawAccess(this).sqlite;
  }

  get rawDb() {
    return rawAccess(this).db;
  }
}

export class OlaNoteMemoryDriver extends SQLiteMemoryDriver {
  onReady?: (sqlite: Sqlite3Static, db: Database) => void;
  onInitError?: (error: unknown) => void;

  constructor(init?: DriverInit) {
    super(init);
  }

  override async init(config: DriverConfig) {
    try {
      await super.init(config);
    } catch (error) {
      this.onInitError?.(error);
      return;
    }
    const { sqlite, db } = rawAccess(this);
    if (sqlite && db) this.onReady?.(sqlite, db);
  }

  get rawSqlite() {
    return rawAccess(this).sqlite;
  }

  get rawDb() {
    return rawAccess(this).db;
  }
}
