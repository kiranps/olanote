import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { SyncConflictError } from "../../../lib/sqlite-sync";
import type {
  WorkspaceChange,
  WorkspaceData,
} from "../../../features/workspace/types";
import type { DatabaseContext } from "../../db/model";
import { checkTreeAsync, pages } from "./schema";

class FieldConflict extends SyncConflictError {}

export class WorkspaceModel {
  readonly #orm: DatabaseContext["orm"];

  constructor(private readonly context: DatabaseContext) {
    this.#orm = context.orm;
  }

  load() {
    return this.read();
  }

  async read(): Promise<WorkspaceData> {
    const workspace: WorkspaceData = { pages: [], documents: {} };
    const rows = await this.#orm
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

  async #updateField(
    id: string,
    field: "title" | "document",
    value: string,
    expected?: string,
  ) {
    let current: string | undefined;
    if (field === "title") {
      current = (
        await this.#orm
          .select({ value: pages.title })
          .from(pages)
          .where(eq(pages.id, id))
          .get()
      )?.value;
    } else {
      const row = await this.#orm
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
      throw new FieldConflict(
        JSON.stringify(
          { pageId: id, field, published: current, attempted: value },
          null,
          2,
        ),
      );
    }
    if (field === "title") {
      await this.#orm
        .update(pages)
        .set({ title: value })
        .where(eq(pages.id, id))
        .run();
    } else {
      await this.#orm
        .update(pages)
        .set({ document: JSON.parse(value) })
        .where(eq(pages.id, id))
        .run();
    }
  }

  async #pageExists(id: string | null) {
    if (id === null) return true;
    return (
      (await this.#orm
        .select({ id: pages.id })
        .from(pages)
        .where(eq(pages.id, id))
        .get()) !== undefined
    );
  }

  async save(change: WorkspaceChange): Promise<WorkspaceData> {
    const data = await this.context.write(
      async () => {
        await this.#apply(change);
        return this.read();
      },
      (error) =>
        error instanceof FieldConflict
          ? error.message
          : JSON.stringify(
              { reason: error.message, attempted: change },
              null,
              2,
            ),
    );
    return data ?? this.read();
  }

  async #apply(change: WorkspaceChange) {
    switch (change.type) {
      case "create":
        if (!(await this.#pageExists(change.page.parentId))) {
          throw new SyncConflictError("The parent page was removed.");
        }
        await this.#orm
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
        const subtree = await this.#orm.values<[string]>(sql`
          WITH RECURSIVE subtree(id) AS (
            SELECT id FROM pages WHERE id = ${change.id}
            UNION ALL
            SELECT pages.id FROM pages JOIN subtree ON pages.parent_id = subtree.id
          ) SELECT id FROM subtree
        `);
        if (subtree.length > 0) {
          await this.#orm
            .delete(pages)
            .where(
              inArray(
                pages.id,
                subtree.map(([id]) => id),
              ),
            )
            .run();
        }
        break;
      }
      case "move":
        if (
          !(await this.#pageExists(change.id)) ||
          !(await this.#pageExists(change.parentId))
        ) {
          throw new SyncConflictError("A page in the move was removed.");
        }
        await this.#orm
          .update(pages)
          .set({ parentId: change.parentId })
          .where(eq(pages.id, change.id))
          .run();
        for (const [index, id] of change.siblingIds.entries()) {
          const parentMatch =
            change.parentId === null
              ? isNull(pages.parentId)
              : eq(pages.parentId, change.parentId);
          await this.#orm
            .update(pages)
            .set({ sortOrder: index + 1 })
            .where(and(eq(pages.id, id), parentMatch))
            .run();
        }
        await checkTreeAsync(this.#orm);
        break;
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
