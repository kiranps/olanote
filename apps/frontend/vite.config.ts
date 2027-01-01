import { request as httpRequest, createServer } from "node:http";
import { request as httpsRequest } from "node:https";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import vitePluginSQLocal from "sqlocal/vite";
import { defineConfig, loadEnv } from "vite";

const isolationHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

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

function sendEmulatorRequest(
  target: URL,
  method: string,
  headers: Record<string, string | string[] | undefined>,
  body?: Buffer,
) {
  return new Promise<{
    status: number;
    headers: Record<string, string | string[] | undefined>;
    body: Buffer;
  }>((resolve, reject) => {
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(
      target,
      { method, headers: { ...headers, host: target.host } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 502,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on("error", reject);
    if (body && body.length > 0) req.write(body);
    req.end();
  });
}

function readRequestBody(req: NodeJS.ReadableStream): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const emulator = new URL(env.GCS_PROXY_TARGET ?? "http://localhost:4443");
  const server = {
    port: 3000,
    strictPort: true,
    headers: isolationHeaders,
  };

  return {
    plugins: [
      vitePluginSQLocal({ coi: false }),
      react(),
      tailwindcss(),
      {
        name: "gcs-emulator-proxy",
        configureServer(vite) {
          const proxy = createServer(async (request, response) => {
            const cors = corsHeaders(request.headers.origin);
            if (request.method === "OPTIONS") {
              response.writeHead(204, cors);
              response.end();
              return;
            }
            try {
              const reqUrl = new URL(request.url ?? "/", "http://localhost");
              const trimmed = reqUrl.pathname.replace(/^\/+/, "");
              const slash = trimmed.indexOf("/");
              if (slash <= 0) {
                response.writeHead(400, {
                  "content-type": "text/plain",
                  ...cors,
                });
                response.end("Invalid GCS object path");
                return;
              }
              const bucket = decodeURIComponent(trimmed.slice(0, slash));
              const object = decodeURIComponent(trimmed.slice(slash + 1));
              const encodedObject = encodeURIComponent(object);

              if (request.method === "GET") {
                const metaUrl = new URL(
                  `/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodedObject}?fields=generation,crc32c`,
                  emulator,
                );
                const meta = await sendEmulatorRequest(metaUrl, "GET", {});
                if (meta.status !== 200) {
                  response.writeHead(meta.status, cors);
                  response.end(meta.body);
                  return;
                }
                const parsed = JSON.parse(meta.body.toString("utf8")) as {
                  generation: string;
                  crc32c?: string;
                };
                const dlUrl = new URL(
                  `/download/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodedObject}?generation=${encodeURIComponent(parsed.generation)}`,
                  emulator,
                );
                const dl = await sendEmulatorRequest(dlUrl, "GET", {});
                const extraHeaders: Record<string, string> = {
                  "x-goog-generation": parsed.generation,
                };
                if (parsed.crc32c) {
                  extraHeaders["x-goog-hash"] = `crc32c=${parsed.crc32c}`;
                }
                if (typeof dl.headers["content-type"] === "string") {
                  extraHeaders["content-type"] = dl.headers["content-type"];
                }
                response.writeHead(dl.status, { ...extraHeaders, ...cors });
                response.end(dl.body);
                return;
              }

              if (request.method === "PUT") {
                const body = await readRequestBody(request);
                const uploadUrl = new URL(
                  `/upload/storage/v1/b/${encodeURIComponent(bucket)}/o`,
                  emulator,
                );
                uploadUrl.searchParams.set("uploadType", "media");
                uploadUrl.searchParams.set("name", object);
                const genMatch = request.headers["x-goog-if-generation-match"];
                if (typeof genMatch === "string") {
                  uploadUrl.searchParams.set("ifGenerationMatch", genMatch);
                }
                const uploadHeaders: Record<string, string> = {};
                if (typeof request.headers["content-type"] === "string") {
                  uploadHeaders["content-type"] =
                    request.headers["content-type"];
                }
                const up = await sendEmulatorRequest(
                  uploadUrl,
                  "POST",
                  uploadHeaders,
                  body,
                );
                const extraHeaders: Record<string, string> = {};
                if (up.status >= 200 && up.status < 300) {
                  try {
                    const parsed = JSON.parse(up.body.toString("utf8")) as {
                      generation?: string;
                    };
                    if (parsed.generation) {
                      extraHeaders["x-goog-generation"] = parsed.generation;
                    }
                  } catch {}
                }
                response.writeHead(up.status, { ...extraHeaders, ...cors });
                response.end(up.body);
                return;
              }

              response.writeHead(405, cors);
              response.end("Method not allowed");
            } catch {
              response.writeHead(502, {
                "content-type": "text/plain",
                ...cors,
              });
              response.end("GCS emulator proxy unavailable");
            }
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
