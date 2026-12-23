import { SQLocalDrizzle } from "sqlocal/drizzle";
import { PageRepository } from "../repositories/page.repo";
import { migrate } from "./helpers/migrate";

export type DatabaseConnection = {
  pages: Pick<
    PageRepository,
    "list" | "get" | "create" | "update" | "move" | "delete"
  >;
  dispose(): void;
};

export function openDatabase(): DatabaseConnection {
  const client = new SQLocalDrizzle({
    databasePath: "/olanote.sqlite3",
    onInit: (sql) => [sql`PRAGMA foreign_keys = ON`],
  });
  const migrations = import.meta.glob<string>("./migrations/*.sql", {
    eager: true,
    query: "?raw",
    import: "default",
  });
  const ready = migrate(client, migrations);
  const repository = new PageRepository(client, ready);
  return {
    pages: repository,
    dispose: () => {
      void ready
        .catch(() => {})
        .then(() => client.destroy())
        .catch(() => {});
    },
  };
}
