import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import vitePluginSQLocal from "sqlocal/vite";
import { defineConfig, loadEnv } from "vite";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const emulator = new URL(env.GCS_PROXY_TARGET ?? "http://localhost:4443");
  const headers = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  const server = { port: 3000, strictPort: true, headers };

  return {
    plugins: [
      vitePluginSQLocal({ coi: false }),
      react(),
      tailwindcss(),
      {
        name: "gcs-emulator-proxy",
        configureServer(vite) {
          const proxy = createServer((request, response) => {
            const target = new URL(emulator);
            const path = new URL(request.url ?? "/", "http://localhost");
            target.pathname = path.pathname;
            target.search = path.search;
            if (request.method === "OPTIONS") {
              response.writeHead(204, corsHeaders(request.headers.origin));
              response.end();
              return;
            }
            const send =
              target.protocol === "https:" ? httpsRequest : httpRequest;
            const upstreamRequest = send(
              target,
              {
                method: request.method,
                headers: { ...request.headers, host: target.host },
              },
              (upstream) => {
                response.writeHead(upstream.statusCode ?? 502, {
                  ...upstream.headers,
                  ...corsHeaders(request.headers.origin),
                });
                upstream.pipe(response);
              },
            );
            upstreamRequest.on("error", () => {
              response.writeHead(502, {
                "content-type": "text/plain",
                ...corsHeaders(request.headers.origin),
              });
              response.end("GCS emulator proxy unavailable");
            });
            request.pipe(upstreamRequest);
          });
          proxy.listen(4444, "localhost");
          vite.httpServer?.once("close", () => proxy.close());
        },
      },
    ],
    resolve: {
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    optimizeDeps: { exclude: ["@sqlite.org/sqlite-wasm"] },
    worker: { format: "es" },
    server,
    preview: server,
  };
});

function corsHeaders(origin?: string) {
  const allowedOrigins = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://[::1]:3000",
  ];
  return {
    "access-control-allow-origin":
      origin && allowedOrigins.includes(origin) ? origin : allowedOrigins[0],
    vary: "Origin",
    "access-control-allow-methods": "GET, PUT, OPTIONS",
    "access-control-allow-headers": "Content-Type, x-goog-if-generation-match",
    "access-control-expose-headers": "x-goog-generation, x-goog-hash",
  };
}
