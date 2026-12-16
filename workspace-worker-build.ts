export const sqliteWasmPath = Bun.resolveSync(
  "@sqlite.org/sqlite-wasm/sqlite3.wasm",
  import.meta.dir,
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
