import { drizzle } from "drizzle-orm/sqlite-proxy";
import {
  type GcsSyncOptions,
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
  sync(options: GcsSyncOptions): Promise<void>;
  clear(): Promise<void>;
  dispose(): Promise<void>;
};

export async function clearOpfsStorage(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  const names: string[] = [];
  for await (const name of root.keys()) names.push(name);
  await Promise.all(
    names.map((name) => root.removeEntry(name, { recursive: true })),
  );
}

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
    return initializeSync(client, "pages");
  });
  const repository = new PageRepository(client, db, ready);
  const remote = createRemoteSync(client, ready);
  let clearing: Promise<void> | undefined;
  return {
    pages: repository,
    sync: remote.sync,
    clear: () => {
      clearing ??= remote
        .dispose()
        .catch(() => {})
        .then(clearOpfsStorage);
      return clearing;
    },
    dispose: () => remote.dispose(),
  };
}
