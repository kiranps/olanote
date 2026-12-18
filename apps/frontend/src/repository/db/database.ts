import {
  SqliteSyncPlugin,
  type SyncPluginOptions,
} from "../../lib/sqlite-sync";
import { createModels } from "../models";
import { databaseConfig, syncOptions } from "./config";
import { drizzleSqlite } from "./drizzle";
import { migrateDatabase } from "./migrations";
import type { ModelHandlers } from "./model";
import type { DatabaseContracts } from "./worker-protocol";
import { openOpfsDatabase, type OpenedDatabase } from "./sqlite";

export function createDatabase(
  { sqlite, db }: OpenedDatabase,
  createTransport: SyncPluginOptions["createTransport"] = syncOptions.createTransport,
) {
  db.exec(
    "PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL; PRAGMA trusted_schema = OFF",
  );
  const orm = drizzleSqlite(db);
  const sync = new SqliteSyncPlugin(sqlite, db, {
    ...syncOptions,
    createTransport,
  });
  migrateDatabase(sqlite, db, sync.store);
  const models = createModels({ db, orm, write: sync.write.bind(sync) });

  const services: {
    [S in keyof DatabaseContracts]: ModelHandlers<DatabaseContracts[S]>;
  } = {
    ...models,
    sync: {
      status: () => undefined,
      bind: (namespace) => sync.bind(namespace),
      authorize: (session) => sync.authorize(session),
      run: (credentials, notify) => sync.run(notify, credentials),
      dismiss: (id) => sync.dismiss(id),
    },
  };

  return { db, models, plugins: { sync }, services };
}

export async function openDatabase() {
  const connection = await openOpfsDatabase(databaseConfig.path);
  try {
    return createDatabase(connection);
  } catch (error) {
    connection.db.close();
    throw error;
  }
}
