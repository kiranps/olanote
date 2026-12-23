import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { RunnableQuery } from "drizzle-orm/runnable-query";
import type { SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy";
import type { TransactionHandle } from "sqlocal";
import type { SQLocalDrizzle } from "sqlocal/drizzle";
import { type Page, pages } from "../models/page";

export class PageRepository {
  constructor(
    private readonly client: SQLocalDrizzle,
    private readonly orm: SqliteRemoteDatabase,
    private readonly ready: Promise<void> = Promise.resolve(),
  ) {}

  async #transaction<T>(
    operation: (tx: TransactionHandle) => Promise<T>,
  ): Promise<T> {
    await this.ready;
    return this.client.transaction(operation);
  }

  async #select<T extends Record<string, unknown>>(
    tx: TransactionHandle,
    query: RunnableQuery<T[], "sqlite">,
  ) {
    return tx.query<Record<string, unknown>>(query) as Promise<T[]>;
  }

  async list(): Promise<Page[]> {
    return this.#transaction(async (tx) => {
      return this.#select(
        tx,
        this.orm
          .select()
          .from(pages)
          .orderBy(asc(pages.sortOrder), asc(pages.id)),
      );
    });
  }

  async get(id: string): Promise<Page | undefined> {
    return this.#transaction((tx) => this.#get(tx, id));
  }

  async #get(tx: TransactionHandle, id: string) {
    return (
      await this.#select(
        tx,
        this.orm.select().from(pages).where(eq(pages.id, id)),
      )
    )[0];
  }

  async create(page: Page) {
    return this.#transaction(async (tx) => {
      if (!(await this.#pageExists(tx, page.parentId))) {
        throw new Error("The parent page was removed.");
      }
      await tx.query(
        this.orm.insert(pages).values(page).onConflictDoNothing().toSQL(),
      );
    });
  }

  async update(
    id: string,
    patch: Partial<Pick<Page, "title" | "document">>,
    expected: Partial<Pick<Page, "title" | "document">> = {},
  ) {
    return this.#transaction(async (tx) => {
      const current = await this.#get(tx, id);
      if (!current) throw new Error(`Page ${id} was removed.`);
      for (const field of ["title", "document"] as const) {
        if (patch[field] === undefined) continue;
        if (JSON.stringify(current[field]) === JSON.stringify(patch[field]))
          continue;
        if (
          expected[field] !== undefined &&
          JSON.stringify(current[field]) !== JSON.stringify(expected[field])
        ) {
          throw new Error(`Page ${id} has changed.`);
        }
      }
      await tx.query(
        this.orm.update(pages).set(patch).where(eq(pages.id, id)).toSQL(),
      );
    });
  }

  async delete(id: string) {
    return this.#transaction(async (tx) => {
      const subtree = await tx.sql<{ id: string }>`
        WITH RECURSIVE subtree(id) AS (
          SELECT id FROM pages WHERE id = ${id}
          UNION ALL
          SELECT pages.id FROM pages JOIN subtree ON pages.parent_id = subtree.id
        ) SELECT id FROM subtree
      `;
      if (subtree.length) {
        await tx.query(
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
    });
  }

  async move(id: string, parentId: string | null, siblingIds: string[]) {
    return this.#transaction(async (tx) => {
      if (
        !(await this.#pageExists(tx, id)) ||
        !(await this.#pageExists(tx, parentId))
      ) {
        throw new Error("A page in the move was removed.");
      }
      await tx.query(
        this.orm
          .update(pages)
          .set({ parentId })
          .where(eq(pages.id, id))
          .toSQL(),
      );
      for (const [index, siblingId] of siblingIds.entries()) {
        const parentMatch =
          parentId === null
            ? isNull(pages.parentId)
            : eq(pages.parentId, parentId);
        await tx.query(
          this.orm
            .update(pages)
            .set({ sortOrder: index + 1 })
            .where(and(eq(pages.id, siblingId), parentMatch))
            .toSQL(),
        );
      }
      const cycles = await tx.sql`
        WITH RECURSIVE ancestors(id, parent) AS (
          SELECT id, parent_id FROM pages WHERE parent_id IS NOT NULL
          UNION
          SELECT ancestors.id, pages.parent_id FROM ancestors
          JOIN pages ON pages.id = ancestors.parent
          WHERE pages.parent_id IS NOT NULL
        )
        SELECT 1 FROM ancestors WHERE id = parent LIMIT 1
      `;
      if (cycles.length)
        throw new Error("The change would leave an invalid page tree.");
    });
  }

  async #pageExists(tx: TransactionHandle, id: string | null) {
    return id === null || (await this.#get(tx, id)) !== undefined;
  }
}
