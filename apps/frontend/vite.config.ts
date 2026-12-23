import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import vitePluginSQLocal from "sqlocal/vite";
import { defineConfig } from "vite";

const headers = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};
const server = {
  port: 3000,
  strictPort: true,
  headers,
  proxy: { "/sync": "http://127.0.0.1:3001" },
};

export default defineConfig({
  plugins: [vitePluginSQLocal({ coi: false }), react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  optimizeDeps: { exclude: ["@sqlite.org/sqlite-wasm"] },
  worker: { format: "es" },
  server,
  preview: server,
});
