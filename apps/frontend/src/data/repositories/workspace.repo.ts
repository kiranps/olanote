import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { RunnableQuery } from "drizzle-orm/runnable-query";
import type { TransactionHandle } from "sqlocal";
import { drizzle, type SQLocalDrizzle } from "sqlocal/drizzle";
import type {
  WorkspaceChange,
  WorkspaceData,
} from "../../features/workspace/types";
import { pages } from "../models/workspace";

export class WorkspaceRepository {
  constructor(
    private readonly client: SQLocalDrizzle,
    private readonly ready: Promise<void> = Promise.resolve(),
  ) {}

  async load() {
    await this.ready;
    return this.client.transaction((tx) =>
      new WorkspaceQueries(drizzle(this.client.driver), tx).read(),
    );
  }

  async save(change: WorkspaceChange): Promise<WorkspaceData> {
    await this.ready;
    return this.client.transaction(async (tx) => {
      const orm = drizzle(this.client.driver);
      const queries = new WorkspaceQueries(orm, tx);
      await queries.apply(change);
      return queries.read();
    });
  }
}

class WorkspaceQueries {
  constructor(
    private readonly orm: ReturnType<typeof drizzle>,
    private readonly tx: TransactionHandle,
  ) {}

  async select<T extends Record<string, unknown>>(
    query: RunnableQuery<T[], "sqlite">,
  ) {
    return this.tx.query<Record<string, unknown>>(query) as Promise<T[]>;
  }

  async read(): Promise<WorkspaceData> {
    const workspace: WorkspaceData = { pages: [], documents: {} };
    const rows = await this.select(
      this.orm
        .select({
          id: pages.id,
          parentId: pages.parentId,
          title: pages.title,
          document: pages.document,
        })
        .from(pages)
        .orderBy(asc(pages.sortOrder), asc(pages.id)),
    );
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

  async #updateField(
    id: string,
    field: "title" | "document",
    value: string,
    expected?: string,
  ) {
    const rows = await this.select(
      this.orm.select().from(pages).where(eq(pages.id, id)),
    );
    const row = rows[0];
    const current =
      row && (field === "title" ? row.title : JSON.stringify(row.document));
    if (current === value) return;
    if (
      current === undefined ||
      (expected !== undefined && current !== expected)
    ) {
      throw new Error(
        JSON.stringify(
          { pageId: id, field, published: current, attempted: value },
          null,
          2,
        ),
      );
    }
    await this.tx.query(
      this.orm
        .update(pages)
        .set(
          field === "title"
            ? { title: value }
            : { document: JSON.parse(value) },
        )
        .where(eq(pages.id, id))
        .toSQL(),
    );
  }

  async #pageExists(id: string | null) {
    if (id === null) return true;
    return (
      (
        await this.select(
          this.orm.select({ id: pages.id }).from(pages).where(eq(pages.id, id)),
        )
      ).length > 0
    );
  }

  async apply(change: WorkspaceChange) {
    switch (change.type) {
      case "create":
        if (!(await this.#pageExists(change.page.parentId))) {
          throw new Error("The parent page was removed.");
        }
        await this.tx.query(
          this.orm
            .insert(pages)
            .values({
              id: change.page.id,
              parentId: change.page.parentId,
              title: change.page.title,
              document: [],
              sortOrder: sql<number>`(SELECT coalesce(max(${pages.sortOrder}), 0) + 1 FROM ${pages})`,
            })
            .onConflictDoNothing()
            .toSQL(),
        );
        break;
      case "delete": {
        const subtree = await this.tx.sql<{ id: string }>`
          WITH RECURSIVE subtree(id) AS (
            SELECT id FROM pages WHERE id = ${change.id}
            UNION ALL
            SELECT pages.id FROM pages JOIN subtree ON pages.parent_id = subtree.id
          ) SELECT id FROM subtree
        `;
        if (subtree.length > 0) {
          await this.tx.query(
            this.orm
              .delete(pages)
              .where(
                inArray(
                  pages.id,
                  subtree.map(({ id }) => id),
                ),
              )
              .toSQL(),
          );
        }
        break;
      }
      case "move": {
        if (
          !(await this.#pageExists(change.id)) ||
          !(await this.#pageExists(change.parentId))
        ) {
          throw new Error("A page in the move was removed.");
        }
        await this.tx.query(
          this.orm
            .update(pages)
            .set({ parentId: change.parentId })
            .where(eq(pages.id, change.id))
            .toSQL(),
        );
        for (const [index, id] of change.siblingIds.entries()) {
          const parentMatch =
            change.parentId === null
              ? isNull(pages.parentId)
              : eq(pages.parentId, change.parentId);
          await this.tx.query(
            this.orm
              .update(pages)
              .set({ sortOrder: index + 1 })
              .where(and(eq(pages.id, id), parentMatch))
              .toSQL(),
          );
        }
        const cycles = await this.tx.sql`
          WITH RECURSIVE ancestors(id, parent) AS (
            SELECT id, parent_id FROM pages WHERE parent_id IS NOT NULL
            UNION
            SELECT ancestors.id, pages.parent_id
            FROM ancestors JOIN pages ON pages.id = ancestors.parent
            WHERE pages.parent_id IS NOT NULL
          )
          SELECT 1 FROM ancestors WHERE id = parent LIMIT 1
        `;
        if (cycles.length)
          throw new Error("The change would leave an invalid page tree.");
        break;
      }
      case "rename":
        await this.#updateField(
          change.id,
          "title",
          change.title,
          change.previous,
        );
        break;
      case "edit":
        await this.#updateField(
          change.id,
          "document",
          JSON.stringify(change.document),
          JSON.stringify(change.previous ?? []),
        );
        break;
    }
  }
}
