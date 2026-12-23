import { drizzle, SQLocalDrizzle } from "sqlocal/drizzle";
import { initialPages } from "../../features/workspace/types";
import { pages } from "../models/workspace";
import { WorkspaceRepository } from "../repositories/workspace.repo";
import journal from "./migrations/meta/_journal.json";

export async function migrate(
  client: SQLocalDrizzle,
  statements: Record<string, string>,
) {
  await client.transaction(async (tx) => {
    await tx.sql`CREATE TABLE IF NOT EXISTS __drizzle_migrations (
      id INTEGER PRIMARY KEY,
      created_at INTEGER NOT NULL
    )`;
    const applied = await tx.sql<{
      created_at: number;
    }>`SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1`;
    for (const entry of journal.entries) {
      if ((applied[0]?.created_at ?? 0) >= entry.when) continue;
      const migration = statements[`./migrations/${entry.tag}.sql`];
      if (!migration) throw new Error(`Missing migration: ${entry.tag}`);
      for (const statement of migration.split("--> statement-breakpoint")) {
        if (statement.trim()) await tx.query({ sql: statement, params: [] });
      }
      if (entry.idx === 0) {
        const db = drizzle(client.driver);
        await tx.query(
          db
            .insert(pages)
            .values(
              initialPages.map((page, index) => ({
                ...page,
                sortOrder: index + 1,
              })),
            )
            .toSQL(),
        );
      }
      await tx.sql`INSERT INTO __drizzle_migrations (created_at) VALUES (${entry.when})`;
    }
  });
}

export type DatabaseConnection = {
  workspace: Pick<WorkspaceRepository, "load" | "save">;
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
  const repository = new WorkspaceRepository(client, ready);
  return {
    workspace: repository,
    dispose: () => {
      void ready
        .catch(() => {})
        .then(() => client.destroy())
        .catch(() => {});
    },
  };
}
