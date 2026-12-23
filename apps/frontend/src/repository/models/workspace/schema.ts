import type { Database } from "@sqlite.org/sqlite-wasm";
import { sql } from "drizzle-orm";
import type { SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy";
import {
  type AnySQLiteColumn,
  check,
  integer,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import type { PageDocument } from "../../../editor-schema";
import { initialPages } from "../../../features/workspace/types";
import { SyncConflictError } from "../../../lib/sqlite-sync";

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
  for (const [index, page] of initialPages.entries()) {
    db.exec({
      sql: "INSERT INTO pages (id, parent_id, title, document, sort_order) VALUES (?, ?, ?, ?, ?)",
      bind: [
        page.id,
        page.parentId,
        page.title,
        JSON.stringify(page.document),
        index + 1,
      ],
    });
  }
}

export function seedWorkspaceSchema(db: Database) {
  db.exec(pagesSchema);
  seedPages(db);
}

export function copyPages(from: Database, to: Database) {
  const rows = from.selectObjects(
    "SELECT id, parent_id, title, document, sort_order FROM pages ORDER BY sort_order, id",
  );
  to.exec("DELETE FROM pages");
  for (const row of rows) {
    to.exec({
      sql: "INSERT INTO pages (id, parent_id, title, document, sort_order) VALUES (?, ?, ?, ?, ?)",
      bind: [row.id, row.parent_id, row.title, row.document, row.sort_order],
    });
  }
}

const foreignKeyCheck = "PRAGMA foreign_key_check";
const ancestorCycleCheck = `
  WITH RECURSIVE ancestors(id, parent) AS (
    SELECT id, parent_id FROM pages WHERE parent_id IS NOT NULL
    UNION
    SELECT ancestors.id, pages.parent_id
    FROM ancestors JOIN pages ON pages.id = ancestors.parent
    WHERE pages.parent_id IS NOT NULL
  )
  SELECT 1 FROM ancestors WHERE id = parent LIMIT 1
`;

export function checkTree(db: Database) {
  const invalidForeignKey = db.selectValue(foreignKeyCheck);
  const ancestorCycle = db.selectValue(ancestorCycleCheck);
  if (invalidForeignKey !== undefined || ancestorCycle !== undefined) {
    throw new SyncConflictError("The change would leave an invalid page tree.");
  }
}

export async function checkTreeAsync(orm: SqliteRemoteDatabase) {
  const invalidForeignKey = await orm.get(sql`PRAGMA foreign_key_check`);
  const ancestorCycle = await orm.get(sql`
    WITH RECURSIVE ancestors(id, parent) AS (
      SELECT id, parent_id FROM pages WHERE parent_id IS NOT NULL
      UNION
      SELECT ancestors.id, pages.parent_id
      FROM ancestors JOIN pages ON pages.id = ancestors.parent
      WHERE pages.parent_id IS NOT NULL
    )
    SELECT 1 FROM ancestors WHERE id = parent LIMIT 1
  `);
  if (hasRow(invalidForeignKey) || hasRow(ancestorCycle)) {
    throw new SyncConflictError("The change would leave an invalid page tree.");
  }
}

function hasRow(row: unknown) {
  if (Array.isArray(row)) return row.length > 0;
  return row !== undefined && row !== null;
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
