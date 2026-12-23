import type { SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy";
import type { SQLocalDrizzle } from "sqlocal/drizzle";
import { initialPages } from "../../../features/pages/types";
import { pages } from "../../models/page";
import journal from "../migrations/meta/_journal.json";

export async function migrate(
  client: SQLocalDrizzle,
  db: SqliteRemoteDatabase,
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
      const [tracked] =
        entry.tag === "0001_pages_sync_defaults"
          ? await tx.sql`SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'pages_cloudsync'`
          : [];
      if (tracked) await tx.sql`SELECT cloudsync_begin_alter('pages')`;
      for (const statement of migration.split("--> statement-breakpoint")) {
        if (statement.trim()) await tx.query({ sql: statement, params: [] });
      }
      if (tracked) await tx.sql`SELECT cloudsync_commit_alter('pages')`;
      if (entry.idx === 0) {
        await tx.query(db.insert(pages).values(initialPages).toSQL());
      }
      await tx.sql`INSERT INTO __drizzle_migrations (created_at) VALUES (${entry.when})`;
    }
  });
}
