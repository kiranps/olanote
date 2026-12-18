import {
  Column,
  type ExtractTablesWithRelations,
  SQL,
  Subquery,
  type Query,
  type RelationalSchemaConfig,
  type TablesRelationalConfig,
  is,
  sql,
} from "drizzle-orm";
import { fillPlaceholders } from "drizzle-orm/sql";
import {
  BaseSQLiteDatabase,
  type PreparedQueryConfig,
  type SQLiteExecuteMethod,
  SQLitePreparedQuery,
  SQLiteSession,
  SQLiteSyncDialect,
  SQLiteTransaction,
  type SQLiteTransactionConfig,
  type SelectedFieldsOrdered,
} from "drizzle-orm/sqlite-core";
import type { BindingSpec, Database } from "@sqlite.org/sqlite-wasm";

export type RunResult = {
  changes: number;
  lastInsertRowid: number | bigint;
};

export class SQLiteWasmDatabase<
  TSchema extends Record<string, unknown> = Record<string, never>,
> extends BaseSQLiteDatabase<"sync", RunResult, TSchema> {}

type PreparedConfig = Omit<PreparedQueryConfig, "run">;

class SQLiteWasmSession<
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
> extends SQLiteSession<"sync", RunResult, TFullSchema, TSchema> {
  constructor(
    private client: Database,
    private readonly dialect: SQLiteSyncDialect,
    private schema: RelationalSchemaConfig<TSchema> | undefined,
  ) {
    super(dialect);
  }

  override prepareQuery<T extends PreparedConfig = PreparedConfig>(
    query: Query,
    fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    isResponseInArrayMode: boolean,
    customResultMapper?: (rows: unknown[][]) => unknown,
  ): SQLiteWasmPreparedQuery<T> {
    return new SQLiteWasmPreparedQuery(
      this.client,
      query,
      fields,
      executeMethod,
      isResponseInArrayMode,
      customResultMapper,
    );
  }

  override transaction<T>(
    transaction: (tx: SQLiteWasmTransaction<TFullSchema, TSchema>) => T,
    config?: SQLiteTransactionConfig,
  ): T {
    const tx = new SQLiteWasmTransaction(
      "sync",
      this.dialect,
      this,
      this.schema,
    );
    this.run(sql.raw(`begin${config?.behavior ? ` ${config.behavior}` : ""}`));
    try {
      const result = transaction(tx);
      this.run(sql`commit`);
      return result;
    } catch (error) {
      this.run(sql`rollback`);
      throw error;
    }
  }
}

class SQLiteWasmTransaction<
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
> extends SQLiteTransaction<"sync", RunResult, TFullSchema, TSchema> {
  constructor(
    resultType: "sync",
    private readonly dialect: SQLiteSyncDialect,
    private readonly ownSession: SQLiteWasmSession<TFullSchema, TSchema>,
    schema: RelationalSchemaConfig<TSchema> | undefined,
    nestedIndex = 0,
  ) {
    super(resultType, dialect, ownSession, schema, nestedIndex);
  }

  override transaction<T>(
    transaction: (tx: SQLiteWasmTransaction<TFullSchema, TSchema>) => T,
  ): T {
    const savepointName = `sp${this.nestedIndex}`;
    const tx = new SQLiteWasmTransaction(
      "sync",
      this.dialect,
      this.ownSession,
      this.schema,
      this.nestedIndex + 1,
    );
    this.ownSession.run(sql.raw(`savepoint ${savepointName}`));
    try {
      const result = transaction(tx);
      this.ownSession.run(sql.raw(`release savepoint ${savepointName}`));
      return result;
    } catch (error) {
      this.ownSession.run(sql.raw(`rollback to savepoint ${savepointName}`));
      throw error;
    }
  }
}

class SQLiteWasmPreparedQuery<
  T extends PreparedConfig = PreparedConfig,
> extends SQLitePreparedQuery<{
  type: "sync";
  run: RunResult;
  all: T["all"];
  get: T["get"];
  values: T["values"];
  execute: T["execute"];
}> {
  constructor(
    private client: Database,
    query: Query,
    private fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    private _isResponseInArrayMode: boolean,
    private customResultMapper?: (rows: unknown[][]) => unknown,
  ) {
    super("sync", executeMethod, query);
  }

  run(placeholderValues?: Record<string, unknown>): RunResult {
    const params = fillPlaceholders(this.query.params, placeholderValues ?? {});
    this.client.exec({
      sql: this.query.sql,
      bind: params as BindingSpec,
    });
    const lastInsertRowid = this.client.selectValue(
      "SELECT last_insert_rowid()",
    );
    return {
      changes: Number(this.client.changes(false)),
      lastInsertRowid: Number(lastInsertRowid ?? 0),
    };
  }

  all(placeholderValues?: Record<string, unknown>): T["all"] {
    if (!this.fields && !this.customResultMapper) {
      const params = fillPlaceholders(
        this.query.params,
        placeholderValues ?? {},
      );
      return this.client.exec({
        sql: this.query.sql,
        bind: params as BindingSpec,
        rowMode: "object",
        returnValue: "resultRows",
      }) as T["all"];
    }
    const rows = this.values(placeholderValues) as unknown[][];
    if (this.customResultMapper) {
      return this.customResultMapper(rows) as T["all"];
    }
    const { fields } = this;
    if (!fields) return rows as T["all"];
    return rows.map((row) => mapResultRow(fields, row)) as T["all"];
  }

  get(placeholderValues?: Record<string, unknown>): T["get"] {
    if (!this.fields && !this.customResultMapper) {
      const params = fillPlaceholders(
        this.query.params,
        placeholderValues ?? {},
      );
      const rows = this.client.exec({
        sql: this.query.sql,
        bind: params as BindingSpec,
        rowMode: "object",
        returnValue: "resultRows",
      });
      return rows[0] as T["get"];
    }
    const rows = this.values(placeholderValues) as unknown[][];
    const row = rows[0];
    if (!row) return undefined as T["get"];
    if (this.customResultMapper) {
      return this.customResultMapper([row]) as T["get"];
    }
    const { fields } = this;
    if (!fields) return row as T["get"];
    return mapResultRow(fields, row) as T["get"];
  }

  values(placeholderValues?: Record<string, unknown>): T["values"] {
    const params = fillPlaceholders(this.query.params, placeholderValues ?? {});
    return this.client.exec({
      sql: this.query.sql,
      bind: params as BindingSpec,
      rowMode: "array",
      returnValue: "resultRows",
    }) as T["values"];
  }

  isResponseInArrayMode(): boolean {
    return this._isResponseInArrayMode;
  }
}

function mapResultRow(columns: SelectedFieldsOrdered, row: unknown[]) {
  const result: Record<string, unknown> = {};
  for (const [columnIndex, { path, field }] of columns.entries()) {
    let decoder: { mapFromDriverValue(value: unknown): unknown };
    if (is(field, Column)) {
      decoder = field as unknown as {
        mapFromDriverValue(value: unknown): unknown;
      };
    } else if (is(field, SQL)) {
      decoder = (field as unknown as { decoder: typeof decoder }).decoder;
    } else if (is(field, Subquery)) {
      decoder = (
        field as unknown as {
          _: { sql: { decoder: typeof decoder } };
        }
      )._.sql.decoder;
    } else {
      decoder = (
        field as unknown as {
          sql: { decoder: typeof decoder };
        }
      ).sql.decoder;
    }
    let node = result;
    for (const [pathIndex, segment] of path.entries()) {
      if (pathIndex < path.length - 1) {
        node[segment] ??= {};
        node = node[segment] as Record<string, unknown>;
      } else {
        const raw = row[columnIndex];
        node[segment] = raw === null ? null : decoder.mapFromDriverValue(raw);
      }
    }
  }
  return result;
}

export function drizzleSqlite<
  TSchema extends Record<string, unknown> = Record<string, never>,
>(db: Database): SQLiteWasmDatabase<TSchema> {
  const dialect = new SQLiteSyncDialect();
  const session = new SQLiteWasmSession<
    TSchema,
    ExtractTablesWithRelations<TSchema>
  >(db, dialect, undefined);
  return new SQLiteWasmDatabase<TSchema>("sync", dialect, session, undefined);
}
