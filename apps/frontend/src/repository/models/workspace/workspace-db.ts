import type { Database, Sqlite3Static } from "@sqlite.org/sqlite-wasm";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { drizzleSqlite } from "../../db/drizzle";
import { SyncConflictError, SyncStore } from "../../../lib/sqlite-sync";
import {
  initialPages,
  type WorkspaceChange,
  type WorkspaceData,
} from "./workspace-data";
import { pages } from "./schema";

export const schemaVersion = 1;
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

function createInitialSnapshot(db: Database) {
  db.exec(pagesSchema);
  seedPages(db);
}

function copyPages(from: Database, to: Database) {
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

function checkTree(db: Database) {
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

export class WorkspaceDb {
  readonly store: SyncStore;
  readonly #db: Database;
  readonly #orm: ReturnType<typeof drizzleSqlite>;

  constructor(
    readonly sqlite: Sqlite3Static,
    db: Database,
  ) {
    this.#db = db;
    this.#orm = drizzleSqlite(db);
    this.store = new SyncStore(sqlite, db, {
      schemaVersion,
      seed: createInitialSnapshot,
      validate: checkTree,
    });
    this.#migrate();
  }

  #migrate() {
    const db = this.#db;
    db.exec(
      "PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL; PRAGMA trusted_schema = OFF",
    );
    const version = db.selectValue("PRAGMA user_version");
    if (version === 3) return;
    if (version !== 0 && version !== 1 && version !== 2) {
      throw new Error(`Unsupported workspace schema version: ${version}`);
    }
    db.transaction(() => {
      db.exec("PRAGMA defer_foreign_keys = ON");
      if (version !== 0) db.exec("ALTER TABLE pages RENAME TO legacy_pages");
      db.exec(pagesSchema);
      if (version === 0) seedPages(db);
      else {
        const order = version === 1 ? "position" : "sort_order, position";
        db.exec(`
          INSERT INTO pages
            SELECT id, parent_id, title, document, row_number() OVER (ORDER BY ${order})
            FROM legacy_pages;
          DROP TABLE legacy_pages;
        `);
      }
      db.exec("PRAGMA user_version = 3");
      if (version !== 0) {
        const baseline = new this.sqlite.oo1.DB(":memory:");
        try {
          createInitialSnapshot(baseline);
          const bytes = this.store.capture(
            () => copyPages(db, baseline),
            baseline,
          );
          this.store.enqueue(bytes);
        } finally {
          baseline.close();
        }
      }
    });
  }

  read(): WorkspaceData {
    const workspace: WorkspaceData = { pages: [], documents: {} };
    const rows = this.#orm
      .select({
        id: pages.id,
        parentId: pages.parentId,
        title: pages.title,
        document: pages.document,
      })
      .from(pages)
      .orderBy(asc(pages.sortOrder), asc(pages.id))
      .all();
    for (const row of rows) {
      workspace.pages.push({
        id: row.id,
        parentId: row.parentId,
        title: row.title,
      });
      if (row.document.length > 0)
        Object.defineProperty(workspace.documents, row.id, {
          value: row.document,
          enumerable: true,
          configurable: true,
          writable: true,
        });
    }
    return workspace;
  }

  get version() {
    return this.store.version;
  }

  bind(binding: string) {
    this.store.bind(binding);
  }

  get conflicts() {
    return this.store.conflicts;
  }

  dismiss(id: number) {
    this.store.dismiss(id);
  }

  get pending() {
    return this.store.pending;
  }

  stage(generation: string, version: number) {
    return this.store.stage(generation, version);
  }

  install(...args: Parameters<SyncStore["install"]>) {
    this.store.install(...args);
  }

  initialSnapshot() {
    return this.store.initialSnapshot();
  }

  openSnapshot(...args: Parameters<SyncStore["openSnapshot"]>) {
    return this.store.openSnapshot(...args);
  }

  checkpoint(...args: Parameters<SyncStore["checkpoint"]>) {
    return this.store.checkpoint(...args);
  }

  #updateField(
    id: string,
    field: "title" | "document",
    value: string,
    expected?: string,
  ) {
    let current: string | undefined;
    if (field === "title") {
      current = this.#orm
        .select({ value: pages.title })
        .from(pages)
        .where(eq(pages.id, id))
        .get()?.value;
    } else {
      const row = this.#orm
        .select({ value: pages.document })
        .from(pages)
        .where(eq(pages.id, id))
        .get();
      current = row ? JSON.stringify(row.value) : undefined;
    }
    if (current === value) return;
    if (
      current === undefined ||
      (expected !== undefined && current !== expected)
    ) {
      this.store.addConflict(
        JSON.stringify(
          { pageId: id, field, published: current, attempted: value },
          null,
          2,
        ),
      );
      return;
    }
    if (field === "title") {
      this.#orm
        .update(pages)
        .set({ title: value })
        .where(eq(pages.id, id))
        .run();
    } else {
      this.#orm
        .update(pages)
        .set({ document: JSON.parse(value) })
        .where(eq(pages.id, id))
        .run();
    }
  }

  #pageExists(id: string | null) {
    if (id === null) return true;
    return (
      this.#orm
        .select({ id: pages.id })
        .from(pages)
        .where(eq(pages.id, id))
        .get() !== undefined
    );
  }

  save(change: WorkspaceChange) {
    const db = this.#db;
    db.transaction(() => {
      try {
        const bytes = db.savepoint(() =>
          this.store.capture(() => {
            switch (change.type) {
              case "create":
                if (!this.#pageExists(change.page.parentId)) {
                  throw new SyncConflictError("The parent page was removed.");
                }
                this.#orm
                  .insert(pages)
                  .values({
                    id: change.page.id,
                    parentId: change.page.parentId,
                    title: change.page.title,
                    document: [],
                    sortOrder: sql<number>`(SELECT coalesce(max(${pages.sortOrder}), 0) + 1 FROM ${pages})`,
                  })
                  .onConflictDoNothing()
                  .run();
                break;
              case "delete": {
                const subtree = this.#orm.all<{ id: string }>(sql`
                  WITH RECURSIVE subtree(id) AS (
                    SELECT id FROM pages WHERE id = ${change.id}
                    UNION ALL
                    SELECT pages.id FROM pages JOIN subtree ON pages.parent_id = subtree.id
                  ) SELECT id FROM subtree
                `);
                if (subtree.length > 0) {
                  this.#orm
                    .delete(pages)
                    .where(
                      inArray(
                        pages.id,
                        subtree.map(({ id }) => id),
                      ),
                    )
                    .run();
                }
                break;
              }
              case "move":
                if (
                  !this.#pageExists(change.id) ||
                  !this.#pageExists(change.parentId)
                ) {
                  throw new SyncConflictError(
                    "A page in the move was removed.",
                  );
                }
                this.#orm
                  .update(pages)
                  .set({ parentId: change.parentId })
                  .where(eq(pages.id, change.id))
                  .run();
                for (const [index, id] of change.siblingIds.entries()) {
                  const parentMatch =
                    change.parentId === null
                      ? isNull(pages.parentId)
                      : eq(pages.parentId, change.parentId);
                  this.#orm
                    .update(pages)
                    .set({ sortOrder: index + 1 })
                    .where(and(eq(pages.id, id), parentMatch))
                    .run();
                }
                checkTree(db);
                break;
              case "rename":
                this.#updateField(
                  change.id,
                  "title",
                  change.title,
                  change.previous,
                );
                break;
              case "edit":
                this.#updateField(
                  change.id,
                  "document",
                  JSON.stringify(change.document),
                  JSON.stringify(change.previous ?? []),
                );
                break;
            }
          }),
        );
        this.store.enqueue(bytes);
      } catch (error) {
        if (!(error instanceof SyncConflictError)) throw error;
        this.store.addConflict(
          JSON.stringify({ reason: error.message, attempted: change }, null, 2),
        );
      }
    });
  }
}
