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

export function buildWorkspaceWorker(outdir?: string) {
  return Bun.build({
    entrypoints: [`${import.meta.dir}/src/workspace.worker.ts`],
    target: "browser",
    naming: "workspace.worker.js",
    minify: true,
    outdir,
  });
}
