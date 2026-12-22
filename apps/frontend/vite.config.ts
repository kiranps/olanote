import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const broker = env.CREDENTIAL_BROKER_URL ?? "http://localhost:8080";
  const headers = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  const proxy = {
    "^/auth/(login|refresh|logout)(?:\\?|$)": { target: broker },
    "^/storage/presign(?:\\?|$)": { target: broker },
    "/gcs/": {
      target: env.GCS_PROXY_TARGET ?? "http://localhost:4443",
      changeOrigin: true,
      rewrite: (path: string) => path.replace(/^\/gcs/, ""),
    },
  };
  const server = { port: 3000, strictPort: true, headers, proxy };

  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    optimizeDeps: { exclude: ["@sqlite.org/sqlite-wasm"] },
    worker: { format: "es" },
    server,
    preview: server,
  };
});
