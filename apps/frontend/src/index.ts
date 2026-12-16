import { serve } from "bun";
import index from "./index.html";
import {
  buildWorkspaceWorker,
  opfsProxyPath,
  sqliteWasmPath,
} from "../workspace-worker-build";

const {
  outputs: [worker],
} = await buildWorkspaceWorker();
if (!worker)
  throw new Error("The workspace storage worker could not be built.");

const pageRoute = `/${crypto.randomUUID()}`;
let serverOrigin = "";
const isolatedHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

const server = serve({
  routes: {
    [pageRoute]: index,
    "/storage/workspace.worker.js": new Response(worker, {
      headers: { "Content-Type": "text/javascript", ...isolatedHeaders },
    }),
    "/storage/sqlite3.wasm": new Response(Bun.file(sqliteWasmPath), {
      headers: { "Content-Type": "application/wasm", ...isolatedHeaders },
    }),
    "/storage/sqlite3-opfs-async-proxy.js": new Response(
      Bun.file(opfsProxyPath),
      {
        headers: { "Content-Type": "text/javascript", ...isolatedHeaders },
      },
    ),
    "/*": async () => {
      const response = await fetch(new URL(pageRoute, serverOrigin));
      for (const [name, value] of Object.entries(isolatedHeaders)) {
        response.headers.set(name, value);
      }
      return response;
    },
  },
  development: process.env.NODE_ENV !== "production" && {
    hmr: true,
    console: true,
  },
});
serverOrigin = server.url.origin;

console.log(`Server running at ${server.url}`);
