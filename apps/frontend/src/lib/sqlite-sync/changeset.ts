import type {
  Database,
  Sqlite3Static,
  WasmPointer,
} from "@sqlite.org/sqlite-wasm";

export class SyncConflictError extends Error {}

export type ChangeSession = { pointer: WasmPointer };

export class SqliteChanges {
  constructor(readonly sqlite: Sqlite3Static) {}

  #check(result: number) {
    if (result !== this.sqlite.capi.SQLITE_OK) {
      throw new Error(this.sqlite.capi.sqlite3_js_rc_str(result));
    }
  }

  #output(read: (size: WasmPointer, output: WasmPointer) => number) {
    const { capi, wasm } = this.sqlite;
    return wasm.scopedAllocCall(() => {
      const [size, output] = wasm.scopedAllocPtr(2) as [
        WasmPointer,
        WasmPointer,
      ];
      this.#check(read(size, output));
      const ptr = wasm.peekPtr(output);
      try {
        return wasm.heap8u().slice(ptr, ptr + wasm.peek32(size));
      } finally {
        capi.sqlite3_free(ptr);
      }
    });
  }

  #input<T>(bytes: Uint8Array, read: (ptr: WasmPointer) => T) {
    const { wasm } = this.sqlite;
    const ptr = wasm.allocFromTypedArray(bytes);
    try {
      return read(ptr);
    } finally {
      wasm.dealloc(ptr);
    }
  }

  startCapture(db: Database, tables?: string[]): ChangeSession {
    const { capi, wasm } = this.sqlite;
    return wasm.scopedAllocCall(() => {
      const slot = wasm.scopedAllocPtr(1) as unknown as WasmPointer;
      this.#check(capi.sqlite3session_create(db, "main", slot));
      const pointer = wasm.peekPtr(slot);
      try {
        if (tables) {
          for (const table of tables)
            this.#check(capi.sqlite3session_attach(pointer, table));
        } else {
          this.#check(capi.sqlite3session_attach(pointer, null));
        }
        return { pointer };
      } catch (error) {
        capi.sqlite3session_delete(pointer);
        throw error;
      }
    });
  }

  endCapture(session: ChangeSession) {
    const { capi } = this.sqlite;
    try {
      return this.#output((size, output) =>
        capi.sqlite3session_changeset(session.pointer, size, output),
      );
    } finally {
      capi.sqlite3session_delete(session.pointer);
    }
  }

  cancelCapture(session: ChangeSession) {
    this.sqlite.capi.sqlite3session_delete(session.pointer);
  }

  capture(db: Database, write: () => void, tables?: string[]) {
    const session = this.startCapture(db, tables);
    try {
      write();
    } catch (error) {
      this.cancelCapture(session);
      throw error;
    }
    return this.endCapture(session);
  }

  invert(bytes: Uint8Array) {
    return this.#input(bytes, (ptr) =>
      this.#output((size, output) =>
        this.sqlite.capi.sqlite3changeset_invert(
          bytes.length,
          ptr,
          size,
          output,
        ),
      ),
    );
  }

  group(changesets: Uint8Array[]) {
    const { capi, wasm } = this.sqlite;
    return wasm.scopedAllocCall(() => {
      const slot = wasm.scopedAllocPtr(1) as unknown as WasmPointer;
      this.#check(capi.sqlite3changegroup_new(slot));
      const group = wasm.peekPtr(slot);
      try {
        for (const bytes of changesets) {
          this.#input(bytes, (ptr) =>
            this.#check(capi.sqlite3changegroup_add(group, bytes.length, ptr)),
          );
        }
        return this.#output((size, output) =>
          capi.sqlite3changegroup_output(group, size, output),
        );
      } finally {
        capi.sqlite3changegroup_delete(group);
      }
    });
  }

  #inspect(bytes: Uint8Array, describe: boolean) {
    const { capi, wasm } = this.sqlite;
    return this.#input(bytes, (ptr) =>
      wasm.scopedAllocCall(() => {
        const [slot, table, columns, operation] = wasm.scopedAllocPtr(4) as [
          WasmPointer,
          WasmPointer,
          WasmPointer,
          WasmPointer,
        ];
        this.#check(capi.sqlite3changeset_start(slot, bytes.length, ptr));
        const iterator = wasm.peekPtr(slot);
        const details: unknown[] = [];
        const values = (
          get: typeof capi.sqlite3changeset_new_js,
          count: number,
        ) =>
          Array.from({ length: count }, (_, index) => {
            const value = get(iterator, index);
            return typeof value === "bigint" ? value.toString() : value;
          });
        try {
          let rc = capi.sqlite3changeset_next(iterator);
          for (
            ;
            rc === capi.SQLITE_ROW;
            rc = capi.sqlite3changeset_next(iterator)
          ) {
            this.#check(
              capi.sqlite3changeset_op(iterator, table, columns, operation, 0),
            );
            if (!describe) continue;
            const columnCount = wasm.peek32(columns);
            const op = wasm.peek32(operation);
            details.push({
              table: wasm.cstrToJs(wasm.peekPtr(table)),
              operation:
                op === capi.SQLITE_INSERT
                  ? "insert"
                  : op === capi.SQLITE_DELETE
                    ? "delete"
                    : "update",
              before:
                op === capi.SQLITE_INSERT
                  ? undefined
                  : values(capi.sqlite3changeset_old_js, columnCount),
              attempted:
                op === capi.SQLITE_DELETE
                  ? undefined
                  : values(capi.sqlite3changeset_new_js, columnCount),
            });
          }
          if (rc !== capi.SQLITE_DONE) this.#check(rc);
          return details;
        } finally {
          capi.sqlite3changeset_finalize(iterator);
        }
      }),
    );
  }

  describe(bytes: Uint8Array) {
    return JSON.stringify(this.#inspect(bytes, true), null, 2);
  }

  apply(db: Database, bytes: Uint8Array, validate = false) {
    if (!bytes.length) return;
    if (validate) this.#inspect(bytes, false);
    const { capi } = this.sqlite;
    this.#input(bytes, (ptr) => {
      let conflict = false;
      const result = capi.sqlite3changeset_apply_v2(
        db,
        bytes.length,
        ptr,
        0,
        () => {
          conflict = true;
          return capi.SQLITE_CHANGESET_ABORT;
        },
        0,
        0,
        0,
        0,
      );
      if (conflict)
        throw new SyncConflictError("The published data changed the same row.");
      this.#check(result);
    });
  }
}
