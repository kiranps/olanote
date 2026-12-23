import { drizzle } from "drizzle-orm/sqlite-proxy";
import {
  createRemoteSync,
  createSQLiteSyncClient,
  initializeSync,
} from "../../lib/sqlite_sync";
import { PageRepository } from "../repositories/page.repo";
import { migrate } from "./helpers/migrate";

export type DatabaseConnection = {
  pages: Pick<
    PageRepository,
    "list" | "get" | "create" | "update" | "move" | "delete"
  >;
  sync(endpoint?: string): Promise<void>;
  dispose(): void;
};

export function openDatabase(): DatabaseConnection {
  const client = createSQLiteSyncClient({
    databasePath: "/olanote.sqlite3",
    onInit: (sql) => [sql`PRAGMA foreign_keys = ON`],
  });
  const db = drizzle(client.driver, client.batchDriver);
  const migrations = import.meta.glob<string>("./migrations/*.sql", {
    eager: true,
    query: "?raw",
    import: "default",
  });
  const ready = migrate(client, db, migrations).then(() => {
    // Flag 2 allows existing NOT NULL columns without defaults.
    return initializeSync(client, "pages", 2);
  });
  const repository = new PageRepository(client, db, ready);
  return {
    pages: repository,
    ...createRemoteSync(client, ready),
  };
}
