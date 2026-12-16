import tailwind from "bun-plugin-tailwind";
import { rm } from "node:fs/promises";
import path from "node:path";
import {
  buildWorkspaceWorker,
  opfsProxyPath,
  sqliteWasmPath,
} from "./workspace-worker-build";

const outdir = path.join(process.cwd(), "dist");
await rm(outdir, { recursive: true, force: true });

const entrypoints = [...new Bun.Glob("src/**/*.html").scanSync()];

const workerDir = path.join(outdir, "storage");
const [result, worker] = await Promise.all([
  Bun.build({
    entrypoints,
    outdir,
    plugins: [tailwind],
    minify: true,
    target: "browser",
    sourcemap: "linked",
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
    },
  }),
  buildWorkspaceWorker(workerDir),
]);
const wasm = Bun.file(sqliteWasmPath);
const wasmOutput = path.join(workerDir, "sqlite3.wasm");
await Bun.write(wasmOutput, wasm);
const opfsProxy = Bun.file(opfsProxyPath);
const opfsProxyOutput = path.join(workerDir, "sqlite3-opfs-async-proxy.js");
await Bun.write(opfsProxyOutput, opfsProxy);

for (const output of [
  ...result.outputs,
  ...worker.outputs,
  { path: wasmOutput, size: wasm.size },
  { path: opfsProxyOutput, size: opfsProxy.size },
]) {
  console.log(
    ` ${path.relative(process.cwd(), output.path)}  ${(output.size / 1024).toFixed(1)} KB`,
  );
}
