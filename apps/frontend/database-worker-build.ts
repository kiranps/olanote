import path from "node:path";

const sqlitePackagePath = Bun.resolveSync(
  "@sqlite.org/sqlite-wasm/package.json",
  import.meta.dir,
);

export const sqliteWasmPath = Bun.resolveSync(
  "@sqlite.org/sqlite-wasm/sqlite3.wasm",
  import.meta.dir,
);

export const opfsProxyPath = path.join(
  path.dirname(sqlitePackagePath),
  "dist/sqlite3-opfs-async-proxy.js",
);

export function buildDatabaseWorker(outdir?: string) {
  return Bun.build({
    entrypoints: [`${import.meta.dir}/src/repository/db/worker.ts`],
    target: "browser",
    naming: "database.worker.js",
    minify: true,
    outdir,
  });
}
