import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  check,
  integer,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import type { PageDocument } from "../../editor-schema";

export const pages = sqliteTable(
  "pages",
  {
    id: text("id").primaryKey().notNull(),
    parentId: text("parent_id").references((): AnySQLiteColumn => pages.id),
    title: text("title").notNull().default(""),
    document: text("document", { mode: "json" })
      .$type<PageDocument>()
      .notNull()
      .default([]),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (table) => [
    check(
      "pages_document_array",
      sql`json_valid(${table.document}) AND json_type(${table.document}) = 'array'`,
    ),
  ],
);

export type Page = typeof pages.$inferSelect;
