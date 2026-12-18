import type { Database } from "@sqlite.org/sqlite-wasm";
import { asc, sql } from "drizzle-orm";
import { SyncConflictError } from "../../../lib/sqlite-sync";
import { drizzleSqlite } from "../../db/drizzle";
import { initialPages } from "../../../features/workspace/types";
import {
  type AnySQLiteColumn,
  check,
  integer,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import type { PageDocument } from "../../../editor-schema";

export const pages = sqliteTable(
  "pages",
  {
    id: text("id").primaryKey().notNull(),
    parentId: text("parent_id").references((): AnySQLiteColumn => pages.id),
    title: text("title").notNull(),
    document: text("document", { mode: "json" })
      .$type<PageDocument>()
      .notNull(),
    sortOrder: integer("sort_order").notNull(),
  },
  (table) => [
    check(
      "pages_document_array",
      sql`json_valid(${table.document}) AND json_type(${table.document}) = 'array'`,
    ),
  ],
);

const pagesSchema = `
  CREATE TABLE pages (
    id TEXT PRIMARY KEY NOT NULL,
    parent_id TEXT REFERENCES pages(id),
    title TEXT NOT NULL,
    document TEXT NOT NULL CHECK (json_valid(document) AND json_type(document) = 'array'),
    sort_order INTEGER NOT NULL
  ) STRICT;
`;

function seedPages(db: Database) {
  drizzleSqlite(db)
    .insert(pages)
    .values(
      initialPages.map((page, index) => ({
        id: page.id,
        parentId: page.parentId,
        title: page.title,
        document: page.document,
        sortOrder: index + 1,
      })),
    )
    .run();
}

export function seedWorkspaceSchema(db: Database) {
  db.exec(pagesSchema);
  seedPages(db);
}

export function copyPages(from: Database, to: Database) {
  const source = drizzleSqlite(from);
  const target = drizzleSqlite(to);
  const rows = source
    .select({
      id: pages.id,
      parentId: pages.parentId,
      title: pages.title,
      document: pages.document,
      sortOrder: pages.sortOrder,
    })
    .from(pages)
    .orderBy(asc(pages.sortOrder), asc(pages.id))
    .all();
  target.delete(pages).run();
  if (rows.length > 0) target.insert(pages).values(rows).run();
}

export function checkTree(db: Database) {
  const orm = drizzleSqlite(db);
  const invalidForeignKey = orm.get(sql`PRAGMA foreign_key_check`);
  const ancestorCycle = orm.get(sql`
    WITH RECURSIVE ancestors(id, parent) AS (
      SELECT id, parent_id FROM pages WHERE parent_id IS NOT NULL
      UNION
      SELECT ancestors.id, pages.parent_id
      FROM ancestors JOIN pages ON pages.id = ancestors.parent
      WHERE pages.parent_id IS NOT NULL
    )
    SELECT 1 FROM ancestors WHERE id = parent LIMIT 1
  `);
  if (invalidForeignKey !== undefined || ancestorCycle !== undefined) {
    throw new SyncConflictError("The change would leave an invalid page tree.");
  }
}

export function migrateLegacyPages(db: Database, version: number) {
  db.exec("ALTER TABLE pages RENAME TO legacy_pages");
  db.exec(pagesSchema);
  const order = version === 1 ? "position" : "sort_order, position";
  db.exec(`
    INSERT INTO pages
      SELECT id, parent_id, title, document, row_number() OVER (ORDER BY ${order})
      FROM legacy_pages;
    DROP TABLE legacy_pages;
  `);
}
