import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/data/models/workspace.ts",
  out: "./src/data/db/migrations",
});
