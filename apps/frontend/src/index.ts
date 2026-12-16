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

const brokerOrigin =
  process.env.CREDENTIAL_BROKER_URL ?? "http://localhost:8080";

async function proxyBroker(request: Request) {
  const headers = new Headers();
  for (const name of ["authorization", "content-type", "cookie", "origin"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  try {
    if (Number(request.headers.get("content-length")) > 4096) {
      return new Response("Request is too large", { status: 413 });
    }
    const upstream = await fetch(
      new URL(new URL(request.url).pathname, brokerOrigin),
      {
        method: "POST",
        headers,
        body: request.body,
        redirect: "manual",
        signal: AbortSignal.timeout(12_000),
      },
    );
    const responseHeaders = new Headers({ "Cache-Control": "no-store" });
    const contentType = upstream.headers.get("content-type");
    if (contentType) responseHeaders.set("content-type", contentType);
    for (const cookie of upstream.headers.getSetCookie()) {
      responseHeaders.append("set-cookie", cookie);
    }
    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch {
    return new Response("Credential broker is unavailable", {
      status: 502,
      headers: { "Cache-Control": "no-store" },
    });
  }
}

const server = serve({
  routes: {
    [pageRoute]: index,
    "/auth/login": { POST: proxyBroker },
    "/auth/refresh": { POST: proxyBroker },
    "/storage/presign": { POST: proxyBroker },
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
