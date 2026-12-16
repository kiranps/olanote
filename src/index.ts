import { serve } from "bun";
import index from "./index.html";
import {
  buildWorkspaceWorker,
  sqliteWasmPath,
} from "../workspace-worker-build";

const {
  outputs: [worker],
} = await buildWorkspaceWorker();
if (!worker)
  throw new Error("The workspace storage worker could not be built.");

const server = serve({
  routes: {
    "/storage/workspace.worker.js": new Response(worker, {
      headers: { "Content-Type": "text/javascript" },
    }),
    "/storage/sqlite3.wasm": new Response(Bun.file(sqliteWasmPath), {
      headers: { "Content-Type": "application/wasm" },
    }),
    "/*": index,
  },
  development: process.env.NODE_ENV !== "production" && {
    hmr: true,
    console: true,
  },
});

console.log(`Server running at ${server.url}`);
